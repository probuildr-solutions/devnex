#include <napi.h>

#include "credentials.h"
#include "http_parser.h"
#include "ws_codec.h"
#include "mysql_codec.h"
#include "pg_codec.h"

static Napi::Object Init(Napi::Env env, Napi::Object exports) {
  devnex::InitMysqlCodec(env, exports);
  devnex::InitPgCodec(env, exports);
  devnex::InitHttpParser(env, exports);
  devnex::InitWsCodec(env, exports);
  devnex::InitCredentials(env, exports);
  return exports;
}

NODE_API_MODULE(devnex_native, Init)
