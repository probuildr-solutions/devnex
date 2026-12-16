// PostgreSQL frontend/backend protocol 3: message framing and text-format DataRow decoding.
// Every length read from the wire is bounds-checked; server input is untrusted.
#include "pg_codec.h"

#include <cstdint>
#include <cstdlib>
#include <string>
#include <vector>

namespace devnex {
namespace {

// Column kinds, mirrored in native/index.ts.
enum ColumnKind : uint8_t { kString = 0, kNumber = 1 };

uint32_t BigEndian32(const uint8_t* p) {
  return (static_cast<uint32_t>(p[0]) << 24) | (static_cast<uint32_t>(p[1]) << 16) |
         (static_cast<uint32_t>(p[2]) << 8) | static_cast<uint32_t>(p[3]);
}

class PgFramer : public Napi::ObjectWrap<PgFramer> {
 public:
  static void Register(Napi::Env env, Napi::Object exports) {
    exports.Set("PgFramer", DefineClass(env, "PgFramer", {InstanceMethod("push", &PgFramer::Push)}));
  }

  explicit PgFramer(const Napi::CallbackInfo& info) : Napi::ObjectWrap<PgFramer>(info) {
    if (info.Length() > 0 && info[0].IsNumber()) {
      double limit = info[0].As<Napi::Number>().DoubleValue();
      if (limit > 0) max_message_ = static_cast<size_t>(limit);
    }
  }

 private:
  // push(Buffer) -> Array<{ type: string, payload: Buffer }>
  Napi::Value Push(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 1 || !info[0].IsBuffer()) throw Napi::TypeError::New(env, "push expects a Buffer");
    auto chunk = info[0].As<Napi::Buffer<uint8_t>>();
    pending_.insert(pending_.end(), chunk.Data(), chunk.Data() + chunk.Length());

    Napi::Array out = Napi::Array::New(env);
    uint32_t count = 0;
    size_t offset = 0;
    while (pending_.size() - offset >= 5) {
      const uint8_t* head = pending_.data() + offset;
      // The length counts itself but not the type byte.
      const size_t length = BigEndian32(head + 1);
      if (length < 4 || length > max_message_) {
        pending_.clear();
        throw Napi::Error::New(env, "PostgreSQL message length is invalid or exceeds the maximum allowed size");
      }
      if (pending_.size() - offset - 1 < length) break;
      const char type = static_cast<char>(head[0]);
      Napi::Object message = Napi::Object::New(env);
      message.Set("type", Napi::String::New(env, &type, 1));
      message.Set("payload", Napi::Buffer<uint8_t>::Copy(env, head + 5, length - 4));
      out.Set(count++, message);
      offset += 1 + length;
    }
    pending_.erase(pending_.begin(), pending_.begin() + static_cast<std::ptrdiff_t>(offset));
    return out;
  }

  std::vector<uint8_t> pending_;
  size_t max_message_ = 64u * 1024u * 1024u;
};

// decodePgRow(payload: Buffer, kinds: Uint8Array) -> Array<string|number|null>
Napi::Value DecodePgRow(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 2 || !info[0].IsBuffer() || !info[1].IsTypedArray() ||
      info[1].As<Napi::TypedArray>().TypedArrayType() != napi_uint8_array) {
    throw Napi::TypeError::New(env, "decodePgRow expects (Buffer, Uint8Array)");
  }
  auto payload = info[0].As<Napi::Buffer<uint8_t>>();
  auto kinds = info[1].As<Napi::Uint8Array>();
  const uint8_t* data = payload.Data();
  const size_t size = payload.Length();
  auto malformed = [&env]() { return Napi::Error::New(env, "Malformed PostgreSQL row message"); };

  if (size < 2 || ((static_cast<size_t>(data[0]) << 8) | data[1]) != kinds.ElementLength()) throw malformed();
  size_t pos = 2;
  Napi::Array row = Napi::Array::New(env, kinds.ElementLength());
  for (uint32_t i = 0; i < kinds.ElementLength(); ++i) {
    if (size - pos < 4) throw malformed();
    const uint32_t length = BigEndian32(data + pos);
    pos += 4;
    if (length == 0xFFFFFFFFu) {
      row.Set(i, env.Null());
      continue;
    }
    if (length > size - pos) throw malformed();
    const char* text = reinterpret_cast<const char*>(data + pos);
    if (kinds[i] == kNumber) {
      std::string copy(text, length);
      row.Set(i, Napi::Number::New(env, std::strtod(copy.c_str(), nullptr)));
    } else {
      row.Set(i, Napi::String::New(env, text, length));
    }
    pos += length;
  }
  if (pos != size) throw malformed();
  return row;
}

}  // namespace

void InitPgCodec(Napi::Env env, Napi::Object exports) {
  PgFramer::Register(env, exports);
  exports.Set("decodePgRow", Napi::Function::New(env, DecodePgRow));
}

}  // namespace devnex
