import { MICROPHONE_PCM } from "./microphonePcm";

/** Windows 自带的 WinMM 采集器；由系统 PowerShell 编译并在无窗口子进程里运行。 */
export const WINDOWS_MICROPHONE_SOURCE = String.raw`
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;

public static class DshMicrophone {
    [StructLayout(LayoutKind.Sequential, Pack = 2)]
    struct Format {
        public ushort Tag, Channels;
        public uint SampleRate, BytesPerSecond;
        public ushort BlockAlign, Bits, Extra;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Header {
        public IntPtr Data;
        public uint Capacity, Recorded;
        public UIntPtr User;
        public uint Flags, Loops;
        public IntPtr Next;
        public UIntPtr Reserved;
    }

    [DllImport("winmm.dll")] static extern uint waveInOpen(out IntPtr input, UIntPtr device, ref Format format, IntPtr callback, IntPtr instance, uint flags);
    [DllImport("winmm.dll")] static extern uint waveInPrepareHeader(IntPtr input, IntPtr header, uint size);
    [DllImport("winmm.dll")] static extern uint waveInAddBuffer(IntPtr input, IntPtr header, uint size);
    [DllImport("winmm.dll")] static extern uint waveInStart(IntPtr input);
    [DllImport("winmm.dll")] static extern uint waveInReset(IntPtr input);
    [DllImport("winmm.dll")] static extern uint waveInUnprepareHeader(IntPtr input, IntPtr header, uint size);
    [DllImport("winmm.dll")] static extern uint waveInClose(IntPtr input);

    const uint Done = 1;
    const int QueueLength = 4;
    const int PacketBytes = ${MICROPHONE_PCM.bytesPerLevel};
    const int FrameBytes = ${MICROPHONE_PCM.frameBytes};
    static readonly uint HeaderSize = (uint)Marshal.SizeOf(typeof(Header));
    static void Check(uint result) {
        if (result != 0) throw new IOException("Windows microphone error: " + result);
    }

    public static void Capture(int maxBytes) {
        using (Stream inputPipe = Console.OpenStandardInput()) {
            var stop = Task.Factory.StartNew(() => inputPipe.ReadByte());
            if (stop.IsCompleted) return;
            var format = new Format { Tag = ${MICROPHONE_PCM.formatTag}, Channels = ${MICROPHONE_PCM.channels}, SampleRate = ${MICROPHONE_PCM.sampleRate},
                BytesPerSecond = ${MICROPHONE_PCM.bytesPerSecond}, BlockAlign = FrameBytes, Bits = ${MICROPHONE_PCM.bitsPerSample} };
            IntPtr input;
            Check(waveInOpen(out input, new UIntPtr(uint.MaxValue), ref format, IntPtr.Zero, IntPtr.Zero, 0));
            var headers = new IntPtr[QueueLength];
            var buffers = new IntPtr[QueueLength];
            var prepared = new bool[QueueLength];
            try {
                for (int i = 0; i < QueueLength; i++) {
                    buffers[i] = Marshal.AllocHGlobal(PacketBytes);
                    headers[i] = Marshal.AllocHGlobal((int)HeaderSize);
                    Marshal.StructureToPtr(new Header { Data = buffers[i], Capacity = PacketBytes }, headers[i], false);
                    Check(waveInPrepareHeader(input, headers[i], HeaderSize));
                    prepared[i] = true;
                    Check(waveInAddBuffer(input, headers[i], HeaderSize));
                }
                if (stop.IsCompleted) return;
                Check(waveInStart(input));
                using (Stream output = Console.OpenStandardOutput()) {
                    var scratch = new byte[PacketBytes];
                    int next = 0;
                    while (maxBytes > 0 && !stop.IsCompleted) {
                        if (!Drain(headers[next], output, scratch, ref maxBytes)) { Thread.Sleep(10); continue; }
                        Check(waveInAddBuffer(input, headers[next], HeaderSize));
                        next = (next + 1) % QueueLength;
                    }
                    // Reset 将未填满的尾包一起退回。只在明确停止时从队头按顺序收尾。
                    Check(waveInReset(input));
                    if (maxBytes > 0 && stop.IsCompleted && stop.Result == 'q') {
                        for (int remaining = QueueLength; remaining > 0 && maxBytes > 0; remaining--) {
                            Drain(headers[next], output, scratch, ref maxBytes);
                            next = (next + 1) % QueueLength;
                        }
                    }
                }
            } finally {
                waveInReset(input);
                for (int i = 0; i < QueueLength; i++) {
                    if (prepared[i] && waveInUnprepareHeader(input, headers[i], HeaderSize) != 0) continue;
                    if (headers[i] != IntPtr.Zero) Marshal.FreeHGlobal(headers[i]);
                    if (buffers[i] != IntPtr.Zero) Marshal.FreeHGlobal(buffers[i]);
                }
                waveInClose(input);
            }
        }
    }

    static bool Drain(IntPtr ptr, Stream output, byte[] scratch, ref int remaining) {
        var header = (Header)Marshal.PtrToStructure(ptr, typeof(Header));
        if ((header.Flags & Done) == 0) return false;
        int length = Math.Min(Math.Min((int)header.Recorded, scratch.Length), remaining);
        length -= length % FrameBytes;
        if (length > 0) {
            Marshal.Copy(header.Data, scratch, 0, length);
            output.Write(scratch, 0, length);
            output.Flush();
            remaining -= length;
        }
        return true;
    }
}
`;
