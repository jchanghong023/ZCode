using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Security.Cryptography;
using System.Text;

internal sealed class SetupPayload : IDisposable
{
    private static readonly byte[] Magic = Encoding.ASCII.GetBytes("ZSETUP01");
    private readonly FileStream file;
    private readonly long offset;
    private readonly long length;
    private readonly byte[] expected;

    internal SetupPayload(string path)
    {
        file = File.OpenRead(path);
        try
        {
            if (file.Length < 48) return;
            file.Position = file.Length - 48;
            using (var reader = new BinaryReader(file, Encoding.UTF8, true))
            {
                offset = reader.ReadInt64();
                expected = reader.ReadBytes(32);
                if (!reader.ReadBytes(8).SequenceEqual(Magic)) return;
            }
            length = file.Length - 48 - offset;
            if (offset <= 0 || length <= 0 || offset >= file.Length - 48)
                throw new SetupError(1, "invalid-payload", "离线安装包已损坏，请重新获取安装文件。");
        }
        catch
        {
            file.Dispose();
            throw;
        }
    }

    internal bool Available { get { return length > 0; } }

    internal void Extract(string target, string product)
    {
        if (!Available)
            throw new SetupError(1, "missing-payload", "没有内置离线安装载荷，请使用完整安装包。");
        using (var zipData = new WindowStream(file, offset, length))
        using (var sha = SHA256.Create())
        {
            if (!sha.ComputeHash(zipData).SequenceEqual(expected))
                throw new SetupError(1, "invalid-payload", "离线安装包校验失败，请重新获取安装文件。");
            zipData.Position = 0;
            using (var zip = new ZipArchive(zipData, ZipArchiveMode.Read))
            {
                var files = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                foreach (var entry in zip.Entries)
                {
                    if (entry.FullName == "./") continue;
                    var name = entry.FullName.StartsWith("./", StringComparison.Ordinal) ? entry.FullName.Substring(2) : entry.FullName;
                    var isDirectory = name.EndsWith("/", StringComparison.Ordinal);
                    if (isDirectory) name = name.Substring(0, name.Length - 1);
                    var segments = name.Split('/');
                    if (segments.Any(segment => segment.Length == 0 || segment.EndsWith(".", StringComparison.Ordinal) ||
                        segment.EndsWith(" ", StringComparison.Ordinal) || segment.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0 ||
                        SetupFiles.IsDeviceName(segment)) || segments[0].StartsWith(".setup-", StringComparison.OrdinalIgnoreCase))
                        throw new SetupError(1, "invalid-payload-path", "安装包包含无效路径：" + entry.FullName);
                    var destination = Path.Combine(target, String.Join(Path.DirectorySeparatorChar.ToString(), segments));
                    if (isDirectory)
                        Directory.CreateDirectory(destination);
                    else
                    {
                        if (!files.Add(name))
                            throw new SetupError(1, "invalid-payload-path", "安装包包含重复文件：" + entry.FullName);
                        Directory.CreateDirectory(Path.GetDirectoryName(destination));
                        using (var source = entry.Open())
                        using (var output = new FileStream(destination, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                            source.CopyTo(output);
                    }
                }
                if (!files.Contains(product + ".exe") || !files.Contains(product + "-manager.exe"))
                    throw new SetupError(1, "incomplete-payload", "安装包缺少本产品的后台或管理程序。");
            }
        }
    }

    internal void WriteMaintenanceHost(string target)
    {
        using (var header = new WindowStream(file, 0, offset))
        using (var output = new FileStream(target, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            header.CopyTo(output);
    }

    public void Dispose() { file.Dispose(); }

    private sealed class WindowStream : Stream
    {
        private readonly Stream source;
        private readonly long start;
        private readonly long length;
        private long position;

        internal WindowStream(Stream source, long start, long length)
        {
            this.source = source;
            this.start = start;
            this.length = length;
        }

        public override bool CanRead { get { return true; } }
        public override bool CanSeek { get { return true; } }
        public override bool CanWrite { get { return false; } }
        public override long Length { get { return length; } }
        public override long Position { get { return position; } set { Seek(value, SeekOrigin.Begin); } }
        public override int Read(byte[] buffer, int offset, int count)
        {
            if (position >= length) return 0;
            source.Position = start + position;
            var read = source.Read(buffer, offset, (int)Math.Min(count, length - position));
            position += read;
            return read;
        }
        public override long Seek(long value, SeekOrigin origin)
        {
            var next = origin == SeekOrigin.Begin ? value : checked((origin == SeekOrigin.Current ? position : length) + value);
            if (next < 0) throw new IOException("Invalid payload offset");
            return position = next;
        }
        public override void SetLength(long value) { throw new NotSupportedException(); }
        public override void Write(byte[] buffer, int offset, int count) { throw new NotSupportedException(); }
        public override void Flush() { }
    }
}
