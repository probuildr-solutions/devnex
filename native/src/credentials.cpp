// OS credential store. Windows uses Credential Manager directly. macOS and Linux
// are served by Electron safeStorage (Keychain / Secret Service) in packages/core.
#include "credentials.h"

#ifdef _WIN32
#include <windows.h>
#include <wincred.h>

#include <string>

namespace devnex {
namespace {

std::wstring Widen(const Napi::Env& env, const Napi::Value& value) {
  if (!value.IsString()) throw Napi::TypeError::New(env, "expected a string");
  std::u16string text = value.As<Napi::String>().Utf16Value();
  return std::wstring(text.begin(), text.end());
}

Napi::Error Failure(const Napi::Env& env, const char* operation) {
  return Napi::Error::New(env, std::string(operation) + " failed with Windows error " +
                                   std::to_string(GetLastError()));
}

Napi::Value Write(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  std::wstring target = Widen(env, info[0]);
  if (!info[1].IsBuffer()) throw Napi::TypeError::New(env, "secret must be a Buffer");
  auto secret = info[1].As<Napi::Buffer<uint8_t>>();
  if (secret.Length() > CRED_MAX_CREDENTIAL_BLOB_SIZE) throw Napi::Error::New(env, "secret is too large");

  CREDENTIALW credential = {};
  credential.Type = CRED_TYPE_GENERIC;
  credential.TargetName = const_cast<LPWSTR>(target.c_str());
  credential.CredentialBlob = secret.Data();
  credential.CredentialBlobSize = static_cast<DWORD>(secret.Length());
  credential.Persist = CRED_PERSIST_LOCAL_MACHINE;
  if (!CredWriteW(&credential, 0)) throw Failure(env, "CredWrite");
  return env.Undefined();
}

Napi::Value Read(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  std::wstring target = Widen(env, info[0]);
  PCREDENTIALW credential = nullptr;
  if (!CredReadW(target.c_str(), CRED_TYPE_GENERIC, 0, &credential)) {
    if (GetLastError() == ERROR_NOT_FOUND) return env.Null();
    throw Failure(env, "CredRead");
  }
  auto secret = Napi::Buffer<uint8_t>::Copy(env, credential->CredentialBlob, credential->CredentialBlobSize);
  SecureZeroMemory(credential->CredentialBlob, credential->CredentialBlobSize);
  CredFree(credential);
  return secret;
}

Napi::Value Remove(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  std::wstring target = Widen(env, info[0]);
  if (!CredDeleteW(target.c_str(), CRED_TYPE_GENERIC, 0) && GetLastError() != ERROR_NOT_FOUND) {
    throw Failure(env, "CredDelete");
  }
  return env.Undefined();
}

}  // namespace

void InitCredentials(Napi::Env env, Napi::Object exports) {
  exports.Set("credentialWrite", Napi::Function::New(env, Write));
  exports.Set("credentialRead", Napi::Function::New(env, Read));
  exports.Set("credentialDelete", Napi::Function::New(env, Remove));
}

}  // namespace devnex

#else

namespace devnex {
void InitCredentials(Napi::Env, Napi::Object) {}
}  // namespace devnex

#endif
