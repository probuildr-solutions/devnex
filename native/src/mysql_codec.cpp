// MySQL client/server protocol: packet framing and text-protocol row decoding.
// Every length read from the wire is bounds-checked; server input is untrusted.
#include "mysql_codec.h"

#include <algorithm>
#include <cstdint>
#include <cstdlib>
#include <string>
#include <vector>

namespace devnex {
namespace {

constexpr size_t kMaxChunk = 0xFFFFFF;

// Column kinds, mirrored in native/index.ts.
enum ColumnKind : uint8_t { kString = 0, kNumber = 1, kBinary = 2 };

class PacketFramer : public Napi::ObjectWrap<PacketFramer> {
 public:
  static void Register(Napi::Env env, Napi::Object exports) {
    Napi::Function ctor = DefineClass(
        env, "PacketFramer",
        {InstanceMethod("push", &PacketFramer::Push), InstanceMethod("reset", &PacketFramer::Reset)});
    exports.Set("PacketFramer", ctor);
  }

  explicit PacketFramer(const Napi::CallbackInfo& info) : Napi::ObjectWrap<PacketFramer>(info) {
    if (info.Length() > 0 && info[0].IsNumber()) {
      double limit = info[0].As<Napi::Number>().DoubleValue();
      if (limit > 0) max_packet_ = static_cast<size_t>(limit);
    }
  }

 private:
  Napi::Value Push(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 1 || !info[0].IsBuffer()) throw Napi::TypeError::New(env, "push expects a Buffer");
    auto chunk = info[0].As<Napi::Buffer<uint8_t>>();
    pending_.insert(pending_.end(), chunk.Data(), chunk.Data() + chunk.Length());

    Napi::Array out = Napi::Array::New(env);
    uint32_t count = 0;
    size_t offset = 0;
    while (pending_.size() - offset >= 4) {
      const uint8_t* head = pending_.data() + offset;
      size_t length = static_cast<size_t>(head[0]) | (static_cast<size_t>(head[1]) << 8) |
                      (static_cast<size_t>(head[2]) << 16);
      uint8_t seq = head[3];
      if (message_.size() + length > max_packet_) {
        Clear();
        throw Napi::Error::New(env, "MySQL packet exceeds the maximum allowed size");
      }
      if (pending_.size() - offset - 4 < length) break;
      message_.insert(message_.end(), head + 4, head + 4 + length);
      offset += 4 + length;
      // A chunk of exactly 0xFFFFFF bytes means the payload continues in the next packet.
      if (length == kMaxChunk) continue;

      Napi::Object packet = Napi::Object::New(env);
      packet.Set("seq", Napi::Number::New(env, seq));
      packet.Set("payload", Napi::Buffer<uint8_t>::Copy(env, message_.data(), message_.size()));
      out.Set(count++, packet);
      message_.clear();
    }
    pending_.erase(pending_.begin(), pending_.begin() + static_cast<std::ptrdiff_t>(offset));
    return out;
  }

  void Reset(const Napi::CallbackInfo&) { Clear(); }

  void Clear() {
    pending_.clear();
    message_.clear();
  }

  std::vector<uint8_t> pending_;
  std::vector<uint8_t> message_;
  size_t max_packet_ = 64u * 1024u * 1024u;
};

// Reads a length-encoded integer. Returns false if the input is truncated.
bool ReadLength(const uint8_t* data, size_t size, size_t& pos, uint64_t& value, bool& is_null) {
  if (pos >= size) return false;
  uint8_t first = data[pos++];
  is_null = false;
  size_t width = 0;
  if (first < 0xFB) {
    value = first;
    return true;
  }
  if (first == 0xFB) {
    is_null = true;
    value = 0;
    return true;
  }
  if (first == 0xFC) width = 2;
  else if (first == 0xFD) width = 3;
  else if (first == 0xFE) width = 8;
  else return false;
  if (size - pos < width) return false;
  value = 0;
  for (size_t i = 0; i < width; ++i) value |= static_cast<uint64_t>(data[pos + i]) << (8 * i);
  pos += width;
  return true;
}

// decodeTextRow(payload: Buffer, kinds: Uint8Array) -> Array<string|number|Buffer|null>
Napi::Value DecodeTextRow(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 2 || !info[0].IsBuffer() || !info[1].IsTypedArray() ||
      info[1].As<Napi::TypedArray>().TypedArrayType() != napi_uint8_array) {
    throw Napi::TypeError::New(env, "decodeTextRow expects (Buffer, Uint8Array)");
  }
  auto payload = info[0].As<Napi::Buffer<uint8_t>>();
  auto kinds = info[1].As<Napi::Uint8Array>();
  const uint8_t* data = payload.Data();
  const size_t size = payload.Length();
  size_t pos = 0;

  Napi::Array row = Napi::Array::New(env, kinds.ElementLength());
  for (uint32_t i = 0; i < kinds.ElementLength(); ++i) {
    uint64_t length = 0;
    bool is_null = false;
    if (!ReadLength(data, size, pos, length, is_null) || (!is_null && length > size - pos)) {
      throw Napi::Error::New(env, "Malformed MySQL row packet");
    }
    if (is_null) {
      row.Set(i, env.Null());
      continue;
    }
    const char* text = reinterpret_cast<const char*>(data + pos);
    const size_t len = static_cast<size_t>(length);
    switch (kinds[i]) {
      case kNumber: {
        std::string copy(text, len);
        row.Set(i, Napi::Number::New(env, std::strtod(copy.c_str(), nullptr)));
        break;
      }
      case kBinary:
        row.Set(i, Napi::Buffer<uint8_t>::Copy(env, data + pos, len));
        break;
      default:
        row.Set(i, Napi::String::New(env, text, len));
    }
    pos += len;
  }
  if (pos != size) throw Napi::Error::New(env, "Malformed MySQL row packet");
  return row;
}

}  // namespace

void InitMysqlCodec(Napi::Env env, Napi::Object exports) {
  PacketFramer::Register(env, exports);
  exports.Set("decodeTextRow", Napi::Function::New(env, DecodeTextRow));
}

}  // namespace devnex
