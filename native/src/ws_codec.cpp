// WebSocket frame parser for the client side (RFC 6455). Server input is untrusted:
// message size is bounded and protocol violations are errors. No extensions are negotiated.
#include "ws_codec.h"

#include <cstdint>
#include <string>

namespace devnex {
namespace {

class WsParser : public Napi::ObjectWrap<WsParser> {
 public:
  static void Register(Napi::Env env, Napi::Object exports) {
    exports.Set("WsParser", DefineClass(env, "WsParser", {InstanceMethod("push", &WsParser::Push)}));
  }

  // new WsParser(maxMessageBytes)
  explicit WsParser(const Napi::CallbackInfo& info) : Napi::ObjectWrap<WsParser>(info) {
    if (info.Length() < 1 || !info[0].IsNumber()) throw Napi::TypeError::New(info.Env(), "WsParser expects a number");
    const double limit = info[0].As<Napi::Number>().DoubleValue();
    max_message_ = limit > 0 ? static_cast<uint64_t>(limit) : 0;
  }

 private:
  // push(Buffer) -> [{opcode, data}] for every message or control frame completed by these bytes.
  Napi::Value Push(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 1 || !info[0].IsBuffer()) throw Napi::TypeError::New(env, "push expects a Buffer");
    if (failed_) throw Napi::Error::New(env, "WebSocket parser has already failed");
    auto chunk = info[0].As<Napi::Buffer<uint8_t>>();
    pending_.append(reinterpret_cast<const char*>(chunk.Data()), chunk.Length());

    Napi::Array messages = Napi::Array::New(env);
    size_t pos = 0;
    while (pending_.size() - pos >= 2) {
      const auto* head = reinterpret_cast<const uint8_t*>(pending_.data()) + pos;
      const bool fin = (head[0] & 0x80) != 0;
      const int opcode = head[0] & 0x0f;
      if (head[0] & 0x70) Fail(env, "reserved bits are set", 1002);
      if (head[1] & 0x80) Fail(env, "server frames must not be masked", 1002);
      if ((opcode > 2 && opcode < 8) || opcode > 10) Fail(env, "unknown opcode", 1002);

      uint64_t length = head[1] & 0x7f;
      size_t header = 2;
      if (length >= 126) {
        const size_t extra = length == 126 ? 2 : 8;
        if (pending_.size() - pos < 2 + extra) break;
        length = 0;
        for (size_t i = 0; i < extra; ++i) length = (length << 8) | head[2 + i];
        header += extra;
      }

      const bool control = opcode >= 8;
      if (control && (!fin || length > 125)) Fail(env, "bad control frame", 1002);
      if (!control) {
        if (opcode == 0 && message_opcode_ == 0) Fail(env, "continuation without a message", 1002);
        if (opcode != 0 && message_opcode_ != 0) Fail(env, "message interrupted by another", 1002);
        // Checked before waiting for the payload, so an announced size cannot grow the buffer.
        if (length > max_message_ - message_.size()) Fail(env, "message is too large", 1009);
      }
      if (pending_.size() - pos - header < length) break;

      const size_t size = static_cast<size_t>(length);
      const char* payload = pending_.data() + pos + header;
      if (control) {
        Emit(env, messages, opcode, payload, size);
      } else {
        if (opcode != 0) message_opcode_ = opcode;
        message_.append(payload, size);
        if (fin) {
          Emit(env, messages, message_opcode_, message_.data(), message_.size());
          message_.clear();
          message_opcode_ = 0;
        }
      }
      pos += header + size;
    }
    pending_.erase(0, pos);
    return messages;
  }

  static void Emit(Napi::Env env, Napi::Array& messages, int opcode, const char* data, size_t size) {
    Napi::Object message = Napi::Object::New(env);
    message.Set("opcode", Napi::Number::New(env, opcode));
    message.Set("data", Napi::Buffer<char>::Copy(env, data, size));
    messages.Set(messages.Length(), message);
  }

  // The thrown error carries the close code to send back.
  [[noreturn]] void Fail(Napi::Env env, const char* reason, int code) {
    failed_ = true;
    pending_.clear();
    message_.clear();
    Napi::Error error = Napi::Error::New(env, std::string("WebSocket protocol error: ") + reason);
    error.Set("closeCode", Napi::Number::New(env, code));
    throw error;
  }

  std::string pending_;
  std::string message_;
  int message_opcode_ = 0;
  uint64_t max_message_ = 0;
  bool failed_ = false;
};

}  // namespace

void InitWsCodec(Napi::Env env, Napi::Object exports) { WsParser::Register(env, exports); }

}  // namespace devnex
