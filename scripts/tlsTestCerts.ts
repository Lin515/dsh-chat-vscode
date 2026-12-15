/**
 * 离线 TLS 测试用的临时证书铸造器（只依赖 node:crypto，不读固定私钥、不调用 OpenSSL）。
 *
 * 每次调用现场生成独立 CA 与叶密钥，写成 PEM 供本地 HTTPS / WSS 使用：
 *  - 默认叶证书 SAN 只有 IP `127.0.0.1`，有效期在生成时刻前后；
 *  - `issueTestServerCert` 可签发过期、主机名不匹配等反例；
 *  - `createTestPki` 另写一份无关 CA（subject 不同），用于“不受信”反例。
 *
 * 只覆盖测试所需的最小 X.509 v3 子集：ECDSA P-256 + SHA-256、CA 基本约束、
 * keyUsage / extKeyUsage(serverAuth)、subjectAltName。不是通用证书工具。
 */
import { generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// ---------- 最小 DER 编码 ----------

function der(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  let header: Buffer;
  if (body.length < 0x80) {
    header = Buffer.from([tag, body.length]);
  } else {
    const bytes: number[] = [];
    for (let rest = body.length; rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest & 0xff);
    header = Buffer.from([tag, 0x80 | bytes.length, ...bytes]);
  }
  return Buffer.concat([header, body]);
}

const seq = (...parts: Buffer[]): Buffer => der(0x30, ...parts);
const setOf = (...parts: Buffer[]): Buffer => der(0x31, ...parts);

function oid(dotted: string): Buffer {
  const arcs = dotted.split(".").map(Number);
  const bytes: number[] = [arcs[0] * 40 + arcs[1]];
  for (const arc of arcs.slice(2)) {
    const chunk: number[] = [arc & 0x7f];
    for (let rest = Math.floor(arc / 0x80); rest > 0; rest = Math.floor(rest / 0x80)) {
      chunk.unshift(0x80 | (rest & 0x7f));
    }
    bytes.push(...chunk);
  }
  return der(0x06, Buffer.from(bytes));
}

function integer(value: number): Buffer {
  return der(0x02, Buffer.from([value]));
}

function serialNumber(): Buffer {
  const bytes = randomBytes(16);
  bytes[0] = (bytes[0] & 0x7f) || 1;
  return der(0x02, bytes);
}

function octetString(value: Buffer): Buffer {
  return der(0x04, value);
}

function bitString(value: Buffer, unusedBits = 0): Buffer {
  return der(0x03, Buffer.concat([Buffer.from([unusedBits]), value]));
}

function utf8(value: string): Buffer {
  return der(0x0c, Buffer.from(value, "utf8"));
}

function utcTime(value: Date): Buffer {
  const pad = (n: number) => String(n).padStart(2, "0");
  return der(
    0x18,
    Buffer.from(
      `${value.getUTCFullYear()}${pad(value.getUTCMonth() + 1)}${pad(value.getUTCDate())}${pad(value.getUTCHours())}${pad(value.getUTCMinutes())}${pad(value.getUTCSeconds())}Z`,
      "ascii",
    ),
  );
}

function name(commonName: string): Buffer {
  return seq(
    setOf(seq(oid("2.5.4.10"), utf8("DSH Test"))),
    setOf(seq(oid("2.5.4.3"), utf8(commonName))),
  );
}

const ECDSA_WITH_SHA256 = seq(oid("1.2.840.10045.4.3.2"));

interface KeyPair {
  privateKey: KeyObject;
  publicKeyDer: Buffer;
}

function generateKeyPair(): KeyPair {
  const pair = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return {
    privateKey: pair.privateKey,
    publicKeyDer: Buffer.from(pair.publicKey.export({ type: "spki", format: "der" })),
  };
}

function extension(oidDotted: string, critical: boolean, valueDer: Buffer): Buffer {
  return seq(...(critical ? [oid(oidDotted), der(0x01, Buffer.from([0xff]))] : [oid(oidDotted)]), octetString(valueDer));
}

const EXT_BASIC_CONSTRAINTS = "2.5.29.19";
const EXT_KEY_USAGE = "2.5.29.15";
const EXT_EXT_KEY_USAGE = "2.5.29.37";
const EXT_SUBJECT_ALT_NAME = "2.5.29.17";
const SERVER_AUTH = "1.3.6.1.5.5.7.3.1";

function buildCertificate(input: {
  subject: string;
  issuer: Buffer;
  subjectKey: KeyPair;
  issuerKey: KeyPair;
  validity: Buffer;
  extensions: Buffer[];
}): Buffer {
  const tbs = seq(
    der(0xa0, integer(2)), // version v3
    serialNumber(),
    ECDSA_WITH_SHA256,
    input.issuer,
    input.validity,
    name(input.subject),
    input.subjectKey.publicKeyDer,
    der(0xa3, seq(...input.extensions)),
  );
  const signature = sign("sha256", tbs, input.issuerKey.privateKey);
  return seq(tbs, ECDSA_WITH_SHA256, bitString(signature));
}

function pem(label: string, derBytes: Buffer): string {
  const base64 = derBytes.toString("base64").match(/.{1,64}/g)?.join("\n") ?? "";
  return `-----BEGIN ${label}-----\n${base64}\n-----END ${label}-----\n`;
}

export interface TestCertificateAuthority {
  certPem: string;
  nameDer: Buffer;
  keyPair: KeyPair;
}

/** 自签 CA（ECDSA P-256）。每次调用都生成独立根，不共享固定私钥。 */
export function createTestCertificateAuthority(commonName = "DSH Test Root CA"): TestCertificateAuthority {
  const keyPair = generateKeyPair();
  const now = Date.now();
  const extensions = [
    extension(EXT_BASIC_CONSTRAINTS, true, seq(der(0x01, Buffer.from([0xff])), integer(0))),
    extension(EXT_KEY_USAGE, true, bitString(Buffer.from([0x86]), 1)), // digitalSignature / keyCertSign / cRLSign
  ];
  const nameDer = name(commonName);
  const certDer = buildCertificate({
    subject: commonName,
    issuer: nameDer,
    subjectKey: keyPair,
    issuerKey: keyPair,
    validity: seq(utcTime(new Date(now - 60 * 60 * 1000)), utcTime(new Date(now + 24 * 60 * 60 * 1000))),
    extensions,
  });
  return { certPem: pem("CERTIFICATE", certDer), nameDer, keyPair };
}

export interface IssueServerCertOptions {
  /** 不传时 SAN 只有 IP `127.0.0.1`。 */
  dnsNames?: string[];
  ipAddresses?: string[];
  validFrom?: Date;
  validTo?: Date;
}

/** 用指定 CA 签发叶证书；默认 SAN 仅 `IP:127.0.0.1`，供本地回环 HTTPS / WSS。 */
export function issueTestServerCert(
  ca: TestCertificateAuthority,
  options: IssueServerCertOptions = {},
): { certPem: string; keyPem: string } {
  const keyPair = generateKeyPair();
  const now = Date.now();
  const dnsNames = options.dnsNames ?? [];
  const ipAddresses = options.ipAddresses ?? (options.dnsNames ? [] : ["127.0.0.1"]);
  const altNames = [
    ...dnsNames.map((dns) => der(0x82, Buffer.from(dns, "ascii"))),
    ...ipAddresses.map((address) => der(0x87, Buffer.from(address.split(".").map(Number)))),
  ];
  if (altNames.length === 0) throw new Error("at least one SAN is required");
  const extensions = [
    extension(EXT_BASIC_CONSTRAINTS, true, seq()),
    extension(EXT_KEY_USAGE, true, bitString(Buffer.from([0x80]), 7)), // digitalSignature
    extension(EXT_EXT_KEY_USAGE, false, seq(oid(SERVER_AUTH))),
    extension(EXT_SUBJECT_ALT_NAME, false, seq(...altNames)),
  ];
  const certDer = buildCertificate({
    subject: "DSH Test Server",
    issuer: ca.nameDer,
    subjectKey: keyPair,
    issuerKey: ca.keyPair,
    validity: seq(
      utcTime(options.validFrom ?? new Date(now - 60 * 60 * 1000)),
      utcTime(options.validTo ?? new Date(now + 24 * 60 * 60 * 1000)),
    ),
    extensions,
  });
  return {
    certPem: pem("CERTIFICATE", certDer),
    keyPem: String(keyPair.privateKey.export({ type: "pkcs8", format: "pem" })),
  };
}

export interface TestPki {
  directory: string;
  caFile: string;
  otherCaFile: string;
  caPem: string;
  otherCaPem: string;
  serverCertPem: string;
  serverKeyPem: string;
  authority: TestCertificateAuthority;
  otherAuthority: TestCertificateAuthority;
  dispose(): void;
}

/**
 * 写一组临时 PEM 文件（系统临时目录下的随机目录）：
 * CA、另一份 subject 不同的无关 CA、由该 CA 签发且 SAN 仅 127.0.0.1 的服务器证书与私钥。
 * 调用方必须在 `finally` 里调用 `dispose()`。
 */
export function createTestPki(options: { cert?: IssueServerCertOptions } = {}): TestPki {
  const authority = createTestCertificateAuthority();
  const otherAuthority = createTestCertificateAuthority("DSH Test Other CA");
  const server = issueTestServerCert(authority, options.cert);
  const directory = mkdtempSync(join(tmpdir(), "dsh-tls-test-"));
  const write = (name: string, content: string): string => {
    const path = join(directory, name);
    writeFileSync(path, content, "utf8");
    return path;
  };
  return {
    directory,
    caFile: write("ca.pem", authority.certPem),
    otherCaFile: write("other-ca.pem", otherAuthority.certPem),
    caPem: authority.certPem,
    otherCaPem: otherAuthority.certPem,
    serverCertPem: server.certPem,
    serverKeyPem: server.keyPem,
    authority,
    otherAuthority,
    dispose: () => rmSync(directory, { recursive: true, force: true }),
  };
}
