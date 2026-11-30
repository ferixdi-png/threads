using System.Buffers.Binary;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

if (!OperatingSystem.IsWindows())
    return;

const int MaxMessageBytes = 1024 * 1024;
var input = Console.OpenStandardInput();
var output = Console.OpenStandardOutput();

while (true)
{
    var lengthBytes = ReadExact(input, 4);
    if (lengthBytes is null) break;

    var length = BinaryPrimitives.ReadInt32LittleEndian(lengthBytes);
    if (length <= 0 || length > MaxMessageBytes) break;

    var messageBytes = ReadExact(input, length);
    if (messageBytes is null) break;

    object response;
    try
    {
        using var document = JsonDocument.Parse(messageBytes);
        var root = document.RootElement;
        var action = root.TryGetProperty("action", out var actionElement)
            ? actionElement.GetString()
            : null;

        using var key = LoadOrCreateKey();

        if (action == "getPublicKey")
        {
            response = new
            {
                success = true,
                publicKey = Convert.ToBase64String(key.ExportSubjectPublicKeyInfo())
            };
        }
        else if (action == "sign")
        {
            var payload = root.TryGetProperty("payload", out var payloadElement)
                ? payloadElement.GetString()
                : null;
            if (string.IsNullOrEmpty(payload) || payload.Length > 8192)
                throw new InvalidOperationException("Invalid signing payload.");

            var signature = key.SignData(
                Encoding.UTF8.GetBytes(payload),
                HashAlgorithmName.SHA256,
                DSASignatureFormat.Rfc3279DerSequence);

            response = new
            {
                success = true,
                signature = Convert.ToBase64String(signature)
                    .TrimEnd('=').Replace('+', '-').Replace('/', '_')
            };
        }
        else
        {
            throw new InvalidOperationException("Unknown native host action.");
        }
    }
    catch
    {
        response = new { success = false, error = "Device identity operation failed." };
    }

    var responseBytes = JsonSerializer.SerializeToUtf8Bytes(response);
    var responseLength = new byte[4];
    BinaryPrimitives.WriteInt32LittleEndian(responseLength, responseBytes.Length);
    output.Write(responseLength);
    output.Write(responseBytes);
    output.Flush();
}

static byte[]? ReadExact(Stream stream, int length)
{
    var buffer = new byte[length];
    var offset = 0;
    while (offset < length)
    {
        var read = stream.Read(buffer, offset, length - offset);
        if (read == 0) return offset == 0 ? null : throw new EndOfStreamException();
        offset += read;
    }
    return buffer;
}

static ECDsa LoadOrCreateKey()
{
    using var mutex = new Mutex(false, @"Local\FERIXDI.DeviceIdentity.Key");
    try { mutex.WaitOne(); }
    catch (AbandonedMutexException) { }

    try
    {
        var directory = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
            "FERIXDI", "DeviceIdentity");
        Directory.CreateDirectory(directory);

        var protectedPath = Path.Combine(directory, "device-key.dpapi");
        var entropy = Encoding.UTF8.GetBytes("FERIXDI-THREADS-DEVICE-KEY-V1");

        if (File.Exists(protectedPath))
        {
            var protectedBytes = File.ReadAllBytes(protectedPath);
            var privateBytes = ProtectedData.Unprotect(
                protectedBytes, entropy, DataProtectionScope.CurrentUser);
            try
            {
                var existing = ECDsa.Create();
                existing.ImportPkcs8PrivateKey(privateBytes, out _);
                return existing;
            }
            finally
            {
                CryptographicOperations.ZeroMemory(privateBytes);
            }
        }

        using var created = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        var exported = created.ExportPkcs8PrivateKey();
        try
        {
            var protectedBytes = ProtectedData.Protect(
                exported, entropy, DataProtectionScope.CurrentUser);
            File.WriteAllBytes(protectedPath, protectedBytes);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(exported);
        }

        var result = ECDsa.Create();
        var privateKey = created.ExportPkcs8PrivateKey();
        try { result.ImportPkcs8PrivateKey(privateKey, out _); return result; }
        finally { CryptographicOperations.ZeroMemory(privateKey); }
    }
    finally
    {
        mutex.ReleaseMutex();
    }
}
