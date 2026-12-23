import Foundation
import Security
import LocalAuthentication
import Darwin

// Standalone private executable, not "/usr/bin/security -w PASSWORD" and not
// an interpreter. This service is not configurable. No network, stdout logs,
// credentials in argv/env, Keychain enumeration, or request to change trust.
#if AVM_GMAIL_SELF
let service = "com.avm.portable.gmail.self.smtp.v1"
#else
let service = "com.avm.portable.gmail.smtp.v1"
#endif
func stop(_ n:Int32)->Never { Darwin.exit(n) }
func privateDirectory(_ url:URL)->Bool {
    var info=stat()
    guard lstat(url.path,&info)==0 else{return false}
    return (info.st_mode&S_IFMT)==S_IFDIR && (info.st_mode&0o7777)==0o700 && info.st_uid==geteuid()
}
func privateJSON(_ url:URL,_ limit:Int)->[String:Any]? {
    let fd=Darwin.open(url.path,O_RDONLY|O_NOFOLLOW|O_NONBLOCK)
    guard fd>=0 else{return nil};defer{Darwin.close(fd)}
    var st=stat()
    guard fstat(fd,&st)==0,(st.st_mode&S_IFMT)==S_IFREG,(st.st_mode&0o7777)==0o600,st.st_uid==geteuid(),st.st_nlink==1,st.st_size>=2,st.st_size<=limit else{return nil}
    let f=FileHandle(fileDescriptor:fd,closeOnDealloc:false)
    let data=f.readData(ofLength:limit+1)
    guard data.count==Int(st.st_size),let obj=(try? JSONSerialization.jsonObject(with:data)) as? [String:Any] else{return nil}
    return obj
}
func isGmail(_ a:String)->Bool {
    return a.utf8.count<=74 && !a.contains("..") &&
      a.range(of:#"^[a-z0-9](?:[a-z0-9.]{0,62}[a-z0-9])?@gmail\.com\z"#,options:.regularExpression) != nil
}
func privateOwner()->String? {
    // Use the exact installed helper path and the same private data directory
    // as the calling app. A different app/legacy helper has its own namespace.
    let exe=URL(fileURLWithPath:CommandLine.arguments[0]).standardizedFileURL
    guard exe.path==exe.resolvingSymlinksInPath().path else{return nil}
    let scopeDir=exe.deletingLastPathComponent(),base=scopeDir.deletingLastPathComponent()
    guard privateDirectory(scopeDir) && privateDirectory(base) else{return nil}
    #if AVM_GMAIL_SELF
    guard exe.lastPathComponent=="avm-gmail-self-keychain",scopeDir.lastPathComponent=="gmail-self" else{return nil}
    #else
    guard exe.lastPathComponent=="avm-gmail-keychain",scopeDir.lastPathComponent=="gmail" else{return nil}
    #endif
    guard let identity=privateJSON(base.appendingPathComponent("identity.json"),4096),
      Set(identity.keys)==Set(["version","gmailOwner","dotAddress","graphOwner"]),
      let version=identity["version"] as? NSNumber,CFGetTypeID(version) != CFBooleanGetTypeID(),version.intValue==1,version.doubleValue==1,
      let owner=identity["gmailOwner"] as? String,isGmail(owner),
      let dot=identity["dotAddress"] as? String,dot.utf8.count<=254,
      !dot.contains(".."),dot.range(of:#"^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?@dotmail\.com\z"#,options:.regularExpression) != nil else{return nil}
    if !(identity["graphOwner"] is NSNull) {
      guard let graph=identity["graphOwner"] as? String,graph.utf8.count<=254,!graph.contains(".."),
        graph.range(of:#"^[a-zA-Z0-9._%+-]{1,64}@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\z"#,options:.regularExpression) != nil else{return nil}
    }
    #if !AVM_GMAIL_SELF
    // Legacy direct-Dotmail setup still requires the separate owner record too.
    guard let approved=privateJSON(base.appendingPathComponent("gmail-owner.json"),512),
      approved.count==1,(approved["address"] as? String)==owner else{return nil}
    #endif
    return owner
}
func status(_ code:OSStatus)->Never {
    if code==errSecItemNotFound{stop(3)}
    if code==errSecInteractionNotAllowed||code==errSecAuthFailed||code==errSecUserCanceled{stop(4)}
    stop(5)
}
func validSecret(_ data:Data)->Bool {
    data.count==16 && data.allSatisfy{(48...57).contains($0)||(65...90).contains($0)||(97...122).contains($0)}
}
guard CommandLine.arguments.count==2,["get","set"].contains(CommandLine.arguments[1]) else{stop(5)}
guard let owner=privateOwner() else{stop(6)}
// All stdin is strictly bounded; no address not in the independently reviewed
// owner file can be queried, even by directly invoking this helper.
var input=FileHandle.standardInput.readData(ofLength:128)
guard input.count<128,let cut=input.firstIndex(of:10),
  let wanted=String(data:input[..<cut],encoding:.ascii),wanted==owner else{stop(6)}
var secret=Data(input.suffix(from:input.index(after:cut))); input.resetBytes(in:0..<input.count)
let authContext=LAContext();authContext.interactionNotAllowed=true
let key:[String:Any]=[kSecClass as String:kSecClassGenericPassword,
                      kSecAttrService as String:service,kSecAttrAccount as String:owner,
                      kSecAttrSynchronizable as String:false]
// Disallow unexpected Keychain interaction/access prompts. An explicit operator
// action is required if the login keychain is locked or this executable is denied.
if CommandLine.arguments[1]=="get" {
    guard secret.isEmpty else{stop(5)}
    var q=key;q[kSecReturnData as String]=true;q[kSecMatchLimit as String]=kSecMatchLimitOne
    q[kSecUseAuthenticationContext as String]=authContext
    var raw:CFTypeRef?;let s=SecItemCopyMatching(q as CFDictionary,&raw)
    guard s==errSecSuccess else{status(s)}
    guard var bytes=raw as? Data,validSecret(bytes) else{stop(5)}
    FileHandle.standardOutput.write(bytes);bytes.resetBytes(in:0..<bytes.count);stop(0)
}
guard validSecret(secret) else{stop(5)}
var put=key;put[kSecValueData as String]=secret;put[kSecAttrLabel as String]="AI Visibility Monitor · Gmail"
put[kSecUseAuthenticationContext as String]=authContext
var s=SecItemAdd(put as CFDictionary,nil)
if s==errSecDuplicateItem {
    var q=key;q[kSecUseAuthenticationContext as String]=authContext
    s=SecItemUpdate(q as CFDictionary,[kSecValueData as String:secret] as CFDictionary)
}
secret.resetBytes(in:0..<secret.count)
if s != errSecSuccess{status(s)}
stop(0)
