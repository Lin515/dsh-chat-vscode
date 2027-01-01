/** 宿主选路与独立 supervisor 共用的监听地址解析。只解释数据，不查询或操作进程。 */
import { isIP } from "node:net";

export interface ListenRow {
  /** IPv6 不带方括号。 */
  address: string;
  port: number;
}

function unbracket(host: string): string {
  return host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
}

/** 选路比较有效端口；清理只认 URL 解析后仍明确给出的端口，不补 80 / 443。 */
export function listenerOf(raw: string | undefined, policy: "effective" | "explicit"): ListenRow | undefined {
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
    if (!url.port && policy === "explicit") return undefined;
    const port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
    return port > 0 ? { address: unbracket(url.hostname), port } : undefined;
  } catch {
    return undefined;
  }
}

/** 主机名不做 DNS 查询，通配地址也只匹配自身。IPv6 按 URL 的压缩形式比较。 */
export function matchesListenerAddress(row: ListenRow, target: ListenRow): boolean {
  if (row.port !== target.port) return false;
  if (row.address === target.address) return true;
  if (!row.address.includes(":") || !target.address.includes(":")) return false;
  return listenerOf(`http://[${row.address}]:${row.port}`, "effective")?.address === target.address;
}

/** netstat、lsof、ss 的本地地址列，IPv6 的分隔符是最后一个冒号。 */
export function splitHostPort(text: string): ListenRow | undefined {
  const at = text.lastIndexOf(":");
  if (at <= 0) return undefined;
  const digits = text.slice(at + 1);
  if (!/^\d+$/u.test(digits)) return undefined;
  const port = Number(digits);
  const address = unbracket(text.slice(0, at));
  return address && port > 0 && port <= 65_535 ? { address, port } : undefined;
}

/** Windows netstat -ano：只认 TCP 的本地监听列，PID 与地址必须来自同一行。 */
export function* netstatListeners(stdout: string): Generator<{ pid: number; listener: ListenRow }> {
  for (const line of stdout.split(/\r?\n/u)) {
    const [protocol, local, , state, owner, extra] = line.trim().split(/\s+/u);
    if (protocol !== "TCP" || state !== "LISTENING" || extra !== undefined || !/^\d+$/u.test(owner)) continue;
    const pid = Number(owner);
    if (!Number.isSafeInteger(pid) || pid <= 0) continue;
    const listener = splitHostPort(local);
    if (listener && isIP(listener.address)) yield { pid, listener };
  }
}
