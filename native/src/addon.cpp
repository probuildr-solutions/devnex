#include <napi.h>

#include "credentials.h"
#include "mysql_codec.h"

static Napi::Object Init(Napi::Env env, Napi::Object exports) {
  devnex::InitMysqlCodec(env, exports);
  devnex::InitCredentials(env, exports);
  return exports;
}

NODE_API_MODULE(devnex_native, Init)
