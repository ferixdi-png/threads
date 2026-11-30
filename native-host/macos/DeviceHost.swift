import Foundation
import Security
import CryptoKit

let tag = Data("com.ferixdi.device.identity.v1".utf8)
func identity() throws -> SecKey {
    let query: [String: Any] = [
        kSecClass as String: kSecClassKey,
        kSecAttrApplicationTag as String: tag,
        kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
        kSecReturnRef as String: true
    ]
    var item: CFTypeRef?
    let status = SecItemCopyMatching(query as CFDictionary, &item)
    if status == errSecSuccess, let item = item { return item as! SecKey }
    guard status == errSecItemNotFound else { throw NSError(domain:"Keychain",code:Int(status)) }
    let attributes: [String: Any] = [
        kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
        kSecAttrKeySizeInBits as String: 256,
        kSecPrivateKeyAttrs as String: [
            kSecAttrIsPermanent as String: true,
            kSecAttrApplicationTag as String: tag,
            kSecAttrIsExtractable as String: false
        ]
    ]
    var error: Unmanaged<CFError>?
    if let key = SecKeyCreateRandomKey(attributes as CFDictionary, &error) { return key }
    item = nil
    if SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess, let item = item { return item as! SecKey }
    throw NSError(domain:"Keychain",code:1)
}
func readExact(_ n: Int) -> Data? {
    var result = Data()
    while result.count < n {
        let chunk = FileHandle.standardInput.readData(ofLength:n-result.count)
        if chunk.isEmpty { return nil }
        result.append(chunk)
    }
    return result
}
func respond(_ object: [String:Any]) throws {
    let data = try JSONSerialization.data(withJSONObject:object)
    var length = UInt32(data.count).littleEndian
    FileHandle.standardOutput.write(Data(bytes:&length,count:4))
    FileHandle.standardOutput.write(data)
}
while let header = readExact(4) {
    let length = header.enumerated().reduce(0) { $0 | (Int($1.element) << ($1.offset*8)) }
    guard length > 0 && length <= 1048576, let data = readExact(length) else { break }
    do {
        guard let message = try JSONSerialization.jsonObject(with:data) as? [String:Any] else { throw NSError(domain:"Message",code:1) }
        let key = try identity()
        var error: Unmanaged<CFError>?
        if message["action"] as? String == "getPublicKey" {
            guard let pub = SecKeyCopyPublicKey(key), let raw = SecKeyCopyExternalRepresentation(pub,&error) as Data?, raw.count == 65 else { throw NSError(domain:"Key",code:2) }
            let prefix = Data([0x30,0x59,0x30,0x13,0x06,0x07,0x2a,0x86,0x48,0xce,0x3d,0x02,0x01,0x06,0x08,0x2a,0x86,0x48,0xce,0x3d,0x03,0x01,0x07,0x03,0x42,0x00])
            try respond(["success":true,"publicKey":(prefix+raw).base64EncodedString()])
        } else if message["action"] as? String == "sign", let payload = message["payload"] as? String, !payload.isEmpty, payload.utf8.count <= 8192 {
            guard let signature = SecKeyCreateSignature(key,.ecdsaSignatureMessageX962SHA256,Data(payload.utf8) as CFData,&error) as Data? else { throw NSError(domain:"Sign",code:3) }
            let encoded = signature.base64EncodedString().replacingOccurrences(of:"+",with:"-").replacingOccurrences(of:"/",with:"_").replacingOccurrences(of:"=",with:"")
            try respond(["success":true,"signature":encoded])
        } else { throw NSError(domain:"Message",code:4) }
    } catch { try? respond(["success":false,"error":"Device identity operation failed."]) }
}
