// Incremental HTTP/1.x response parser (RFC 9110 and 9112). Server input is untrusted:
// head, chunk lines and body are all bounded.
#include "http_parser.h"

#include <algorithm>
#include <cstdint>
#include <string>
#include <utility>
#include <vector>

namespace devnex {
namespace {

constexpr size_t kMaxHead = 64 * 1024;
constexpr size_t kMaxLine = 4 * 1024;

enum class State { kHead, kLength, kChunkSize, kChunkData, kChunkEnd, kTrailers, kUntilClose, kDone };

bool IsTokenChar(unsigned char c) {
  if ((c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z')) return true;
  return std::string("!#$%&'*+-.^_`|~").find(static_cast<char>(c)) != std::string::npos;
}

std::string Lower(std::string text) {
  for (char& c : text) {
    if (c >= 'A' && c <= 'Z') c = static_cast<char>(c - 'A' + 'a');
  }
  return text;
}

std::string Trim(const std::string& text) {
  const size_t first = text.find_first_not_of(" \t");
  if (first == std::string::npos) return "";
  return text.substr(first, text.find_last_not_of(" \t") - first + 1);
}

class HttpParser : public Napi::ObjectWrap<HttpParser> {
 public:
  static void Register(Napi::Env env, Napi::Object exports) {
    exports.Set("HttpParser", DefineClass(env, "HttpParser",
                                          {InstanceMethod("push", &HttpParser::Push),
                                           InstanceMethod("finish", &HttpParser::Finish),
                                           InstanceMethod("result", &HttpParser::Result)}));
  }

  // new HttpParser(isHeadRequest, maxBodyBytes)
  explicit HttpParser(const Napi::CallbackInfo& info) : Napi::ObjectWrap<HttpParser>(info) {
    if (info.Length() < 2 || !info[0].IsBoolean() || !info[1].IsNumber()) {
      throw Napi::TypeError::New(info.Env(), "HttpParser expects (boolean, number)");
    }
    head_request_ = info[0].As<Napi::Boolean>().Value();
    const double limit = info[1].As<Napi::Number>().DoubleValue();
    max_body_ = limit > 0 ? static_cast<size_t>(limit) : 0;
  }

 private:
  // push(Buffer) -> true once the response is complete (or the body limit is reached).
  Napi::Value Push(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (info.Length() < 1 || !info[0].IsBuffer()) throw Napi::TypeError::New(env, "push expects a Buffer");
    auto chunk = info[0].As<Napi::Buffer<uint8_t>>();
    if (state_ != State::kDone) {
      pending_.append(reinterpret_cast<const char*>(chunk.Data()), chunk.Length());
      Consume(env);
    }
    return Napi::Boolean::New(env, state_ == State::kDone);
  }

  // Call when the connection ends.
  void Finish(const Napi::CallbackInfo& info) {
    if (state_ == State::kUntilClose) state_ = State::kDone;
    if (state_ != State::kDone) Fail(info.Env(), "The connection closed before the response was complete");
  }

  Napi::Value Result(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();
    if (state_ != State::kDone) throw Napi::Error::New(env, "The response is not complete");
    Napi::Object result = Napi::Object::New(env);
    result.Set("status", Napi::Number::New(env, status_));
    result.Set("statusText", Latin1(env, reason_));
    result.Set("httpVersion", Napi::String::New(env, version_));
    Napi::Array headers = Napi::Array::New(env, headers_.size());
    for (size_t i = 0; i < headers_.size(); ++i) {
      Napi::Array pair = Napi::Array::New(env, 2);
      pair.Set(0u, Latin1(env, headers_[i].first));
      pair.Set(1u, Latin1(env, headers_[i].second));
      headers.Set(static_cast<uint32_t>(i), pair);
    }
    result.Set("headers", headers);
    result.Set("body", Napi::Buffer<char>::Copy(env, body_.data(), body_.size()));
    result.Set("truncated", Napi::Boolean::New(env, truncated_));
    return result;
  }

  // Header bytes are not necessarily UTF-8, so map each byte to one code point.
  static Napi::String Latin1(Napi::Env env, const std::string& text) {
    napi_value value;
    napi_create_string_latin1(env, text.data(), text.size(), &value);
    return Napi::String(env, value);
  }

  [[noreturn]] void Fail(Napi::Env env, const char* message) {
    state_ = State::kDone;
    pending_.clear();
    throw Napi::Error::New(env, message);
  }

  // Takes one CRLF-terminated line from the front of the buffer.
  bool TakeLine(Napi::Env env, std::string& line) {
    const size_t end = pending_.find("\r\n", pos_);
    if (end == std::string::npos) {
      if (pending_.size() - pos_ > kMaxLine) Fail(env, "Malformed HTTP response: line too long");
      return false;
    }
    if (end - pos_ > kMaxLine) Fail(env, "Malformed HTTP response: line too long");
    line = pending_.substr(pos_, end - pos_);
    pos_ = end + 2;
    return true;
  }

  // Moves up to `wanted` bytes of body out of the buffer; returns how many were taken.
  size_t TakeBody(uint64_t wanted) {
    const size_t available = pending_.size() - pos_;
    const size_t take = static_cast<size_t>(std::min<uint64_t>(wanted, available));
    const size_t room = max_body_ - body_.size();
    body_.append(pending_, pos_, std::min(take, room));
    pos_ += take;
    if (take > room) {
      truncated_ = true;
      state_ = State::kDone;
    }
    return take;
  }

  void Consume(Napi::Env env) {
    pos_ = 0;
    std::string line;
    bool progress = true;
    while (progress && state_ != State::kDone) {
      progress = false;
      switch (state_) {
        case State::kHead: {
          const size_t end = pending_.find("\r\n\r\n", pos_);
          if ((end == std::string::npos ? pending_.size() : end) - pos_ > kMaxHead) {
            Fail(env, "Malformed HTTP response: headers too large");
          }
          if (end == std::string::npos) break;
          ParseHead(env, pending_.substr(pos_, end - pos_));
          pos_ = end + 4;
          progress = true;
          break;
        }
        case State::kLength:
        case State::kChunkData: {
          remaining_ -= TakeBody(remaining_);
          if (state_ != State::kDone && remaining_ == 0) {
            state_ = state_ == State::kLength ? State::kDone : State::kChunkEnd;
            progress = true;
          }
          break;
        }
        case State::kUntilClose:
          TakeBody(pending_.size() - pos_);
          break;
        case State::kChunkSize:
          if (!TakeLine(env, line)) break;
          ParseChunkSize(env, line);
          progress = true;
          break;
        case State::kChunkEnd:
          if (pending_.size() - pos_ < 2) break;
          if (pending_.compare(pos_, 2, "\r\n") != 0) Fail(env, "Malformed HTTP response: bad chunk");
          pos_ += 2;
          state_ = State::kChunkSize;
          progress = true;
          break;
        case State::kTrailers:
          if (!TakeLine(env, line)) break;
          trailer_bytes_ += line.size();
          if (trailer_bytes_ > kMaxHead) Fail(env, "Malformed HTTP response: trailers too large");
          if (line.empty()) state_ = State::kDone;
          progress = true;
          break;
        case State::kDone:
          break;
      }
    }
    pending_.erase(0, pos_);
    pos_ = 0;
  }

  void ParseChunkSize(Napi::Env env, const std::string& line) {
    const std::string digits = Trim(line.substr(0, line.find(';')));
    if (digits.empty() || digits.size() > 15) Fail(env, "Malformed HTTP response: bad chunk size");
    uint64_t size = 0;
    for (char c : digits) {
      int value = -1;
      if (c >= '0' && c <= '9') value = c - '0';
      else if (c >= 'a' && c <= 'f') value = c - 'a' + 10;
      else if (c >= 'A' && c <= 'F') value = c - 'A' + 10;
      if (value < 0) Fail(env, "Malformed HTTP response: bad chunk size");
      size = size * 16 + static_cast<uint64_t>(value);
    }
    remaining_ = size;
    state_ = size == 0 ? State::kTrailers : State::kChunkData;
  }

  void ParseHead(Napi::Env env, const std::string& head) {
    size_t start = 0;
    bool first = true;
    headers_.clear();
    while (start <= head.size()) {
      size_t end = head.find("\r\n", start);
      if (end == std::string::npos) end = head.size();
      const std::string line = head.substr(start, end - start);
      start = end + 2;
      if (line.find_first_of(std::string("\r\n\0", 3)) != std::string::npos) {
        Fail(env, "Malformed HTTP response: illegal character in headers");
      }
      if (first) {
        ParseStatusLine(env, line);
        first = false;
        continue;
      }
      const size_t colon = line.find(':');
      if (colon == std::string::npos || colon == 0 ||
          !std::all_of(line.begin(), line.begin() + static_cast<std::ptrdiff_t>(colon),
                       [](char c) { return IsTokenChar(static_cast<unsigned char>(c)); })) {
        Fail(env, "Malformed HTTP response: bad header line");
      }
      headers_.emplace_back(line.substr(0, colon), Trim(line.substr(colon + 1)));
    }

    // Interim responses such as 100 Continue are followed by the real one.
    if (status_ >= 100 && status_ < 200 && status_ != 101) return;
    if (head_request_ || status_ == 101 || status_ == 204 || status_ == 304) {
      state_ = State::kDone;
      return;
    }
    ChooseFraming(env);
  }

  void ParseStatusLine(Napi::Env env, const std::string& line) {
    auto digit = [&line](size_t i) { return line[i] >= '0' && line[i] <= '9'; };
    if (line.size() < 12 || line.compare(0, 7, "HTTP/1.") != 0 || !digit(7) || line[8] != ' ' ||
        !digit(9) || !digit(10) || !digit(11) || (line.size() > 12 && line[12] != ' ')) {
      Fail(env, "Not an HTTP/1.x response");
    }
    version_ = line.substr(5, 3);
    status_ = (line[9] - '0') * 100 + (line[10] - '0') * 10 + (line[11] - '0');
    if (status_ < 100) Fail(env, "Not an HTTP/1.x response");
    reason_ = line.size() > 13 ? line.substr(13) : "";
  }

  void ChooseFraming(Napi::Env env) {
    std::string encodings;
    std::string length;
    for (const auto& header : headers_) {
      const std::string name = Lower(header.first);
      if (name == "transfer-encoding") encodings += (encodings.empty() ? "" : ",") + header.second;
      if (name == "content-length") length += (length.empty() ? "" : ",") + header.second;
    }
    // Transfer-Encoding overrides Content-Length.
    if (!encodings.empty()) {
      const size_t comma = encodings.rfind(',');
      const std::string last = Lower(Trim(comma == std::string::npos ? encodings : encodings.substr(comma + 1)));
      state_ = last == "chunked" ? State::kChunkSize : State::kUntilClose;
      return;
    }
    if (length.empty()) {
      state_ = State::kUntilClose;
      return;
    }
    // Repeated values are only acceptable if they all agree.
    std::string agreed;
    size_t start = 0;
    while (start <= length.size()) {
      size_t end = length.find(',', start);
      if (end == std::string::npos) end = length.size();
      const std::string value = Trim(length.substr(start, end - start));
      start = end + 1;
      if (value.empty() || value.size() > 15 || value.find_first_not_of("0123456789") != std::string::npos ||
          (!agreed.empty() && value != agreed)) {
        Fail(env, "Malformed HTTP response: bad Content-Length");
      }
      agreed = value;
    }
    remaining_ = std::stoull(agreed);
    state_ = remaining_ == 0 ? State::kDone : State::kLength;
  }

  State state_ = State::kHead;
  bool head_request_ = false;
  bool truncated_ = false;
  size_t max_body_ = 0;
  size_t pos_ = 0;
  size_t trailer_bytes_ = 0;
  uint64_t remaining_ = 0;
  int status_ = 0;
  std::string version_;
  std::string reason_;
  std::string pending_;
  std::string body_;
  std::vector<std::pair<std::string, std::string>> headers_;
};

}  // namespace

void InitHttpParser(Napi::Env env, Napi::Object exports) { HttpParser::Register(env, exports); }

}  // namespace devnex
