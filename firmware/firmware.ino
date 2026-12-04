#include <ESPmDNS.h>
#include <Preferences.h>
#include <Seeed_GFX.h>
#include <WiFi.h>
#include <miniz.h>
#include <panel/Panel_EPaper.h>
#include <sys/time.h>
#include <atomic>
#include <initializer_list>

Seeed_GFX display(Seeed_Product::reTerminal_E1001);
Preferences preferences;
WiFiClient client;

constexpr char firmwareVersion[] = "0.1.0";
constexpr char mdnsSuffix[] = ".local";
constexpr uint8_t clockPin = 7;
constexpr uint8_t misoPin = 8;
constexpr uint8_t mosiPin = 9;
constexpr uint8_t chipSelectPin = 10;
constexpr uint8_t dataCommandPin = 11;
constexpr uint8_t resetPin = 12;
constexpr uint8_t busyPin = 13;
constexpr uint8_t batteryAdcPin = 1;
constexpr uint8_t batteryEnablePin = 21;
constexpr uint8_t nextKeyPin = 3;
constexpr uint32_t debounceMs = 40;
constexpr uint16_t panelWidth = 800;
constexpr uint16_t panelHeight = 480;
constexpr size_t rowBytes = panelWidth / 8;
constexpr size_t frameBytes = rowBytes * panelHeight;
constexpr size_t bodyCapacityBytes = 64 * 1024;
constexpr uint32_t busyTimeoutUs = 30000000;
constexpr uint32_t spiClockHz = 10000000;
constexpr uint32_t connectTimeoutMs = 1000;
constexpr uint32_t replyTimeoutMs = 3000;
constexpr uint32_t mdnsTimeoutMs = 1000;
constexpr uint32_t firstRetryDelayMs = 1000;
constexpr uint32_t longestRetryDelayMs = 30000;
constexpr uint32_t wifiAttemptTimeoutMs = 15000;
constexpr uint32_t networkPollMs = 10;
constexpr uint32_t networkStackBytes = 32 * 1024;
constexpr BaseType_t networkCore = 0;
constexpr uint8_t framesPerPass = 20;
constexpr uint8_t partialFrameRate = 0x0C;
constexpr size_t serialTransmitBufferBytes = 1024;

namespace PanelCommand {
constexpr uint8_t panelSetting = 0x00;
constexpr uint8_t powerSetting = 0x01;
constexpr uint8_t powerOff = 0x02;
constexpr uint8_t powerOn = 0x04;
constexpr uint8_t boosterSoftStart = 0x06;
constexpr uint8_t oldPlane = 0x10;
constexpr uint8_t refresh = 0x12;
constexpr uint8_t newPlane = 0x13;
constexpr uint8_t firstLut = 0x20;
constexpr uint8_t frameRate = 0x30;
constexpr uint8_t borderAndDataInterval = 0x50;
constexpr uint8_t resolution = 0x61;
constexpr uint8_t vcomDc = 0x82;
constexpr uint8_t partialWindow = 0x90;
constexpr uint8_t partialIn = 0x91;
constexpr uint8_t cascade = 0xE0;
}

namespace SettingKey {
constexpr char ssid[] = "ssid";
constexpr char password[] = "password";
constexpr char server[] = "server";
constexpr char port[] = "port";
constexpr char token[] = "token";
constexpr char sequence[] = "sequence";
constexpr char lastServerName[] = "last_name";
constexpr char lastAddress[] = "last_address";
}

struct Request {
  char wakeReason[8] = "";
  char body[96] = "";
  uint32_t startUs = 0;
  uint32_t sequence = 0;
  bool waitsForWifi = false;
};

struct Reply {
  bool answered = false;
  int status = 0;
  size_t bodyLength = 0;
  char frameId[24] = "";
  char refreshKind[12] = "";
  char date[40] = "";
  float requestOutMs = 0;
  float firstByteMs = 0;
  float lastByteMs = 0;
  float decodedMs = 0;
};

enum class WifiState : uint8_t { unconfigured, waiting, connecting, up };

uint8_t* frame = nullptr;
uint8_t* shownFrame = nullptr;
uint8_t* bodyBuffer = nullptr;
uint8_t* compressedBuffer = nullptr;
uint8_t* inflateBuffer = nullptr;
char shownFrameId[24] = "";
bool frameUnanswered = false;
bool controllerHoldsShownFrame = false;
bool nextKeyDown = false;
uint32_t nextKeyChangeMs = 0;
bool nextQueued = false;
uint32_t nextEdgeUs = 0;
char lineBuffer[256];
size_t lineLength = 0;
QueueHandle_t requests = nullptr;
QueueHandle_t replies = nullptr;
Request pendingRequest;
std::atomic<uint32_t> wifiFailures{0};
std::atomic<uint32_t> wifiConnections{0};
std::atomic<uint8_t> wifiFailureReason{0};
std::atomic<bool> wifiSettingsChanged{false};
WifiState wifiState = WifiState::waiting;
uint32_t wifiRetryDelayMs = firstRetryDelayMs;
uint32_t wifiNextAttemptMs = 0;
uint32_t wifiAttemptStartMs = 0;
uint32_t wifiFailuresHandled = 0;
uint32_t wifiConnectionsHandled = 0;
String resolvedServerName;
IPAddress serverAddress;

float msSince(uint32_t startUs) { return (micros() - startUs) / 1000.0f; }

void sendToPanel(bool isData, const uint8_t* bytes, size_t length) {
  digitalWrite(dataCommandPin, isData ? HIGH : LOW);
  SPI.beginTransaction(SPISettings(spiClockHz, MSBFIRST, SPI_MODE0));
  digitalWrite(chipSelectPin, LOW);
  SPI.writeBytes(bytes, length);
  digitalWrite(chipSelectPin, HIGH);
  SPI.endTransaction();
}

void panelCommand(uint8_t code, std::initializer_list<uint8_t> data = {}) {
  sendToPanel(false, &code, 1);
  if (data.size() > 0) sendToPanel(true, data.begin(), data.size());
}

void waitReady() {
  const uint32_t startUs = micros();
  while (digitalRead(busyPin) == LOW && micros() - startUs < busyTimeoutUs) pollInput(true);
}

void hardwareReset() {
  digitalWrite(resetPin, LOW);
  delay(10);
  digitalWrite(resetPin, HIGH);
  delay(10);
  waitReady();
  controllerHoldsShownFrame = false;
}

void configurePartialRefresh() {
  hardwareReset();
  panelCommand(PanelCommand::panelSetting, {0x3F});
  panelCommand(PanelCommand::powerSetting, {0x07, 0x17, 0x3F, 0x3F, 0x09});
  panelCommand(PanelCommand::boosterSoftStart, {0x17, 0x17, 0x28, 0x17});
  panelCommand(PanelCommand::frameRate, {partialFrameRate});
  panelCommand(PanelCommand::vcomDc, {0x16});
  panelCommand(PanelCommand::resolution,
               {panelWidth >> 8, panelWidth & 0xFF, panelHeight >> 8, panelHeight & 0xFF});
  const uint8_t levelsByTable[] = {0x00, 0x00, 0x80, 0x40, 0x00, 0x00};
  for (uint8_t table = 0; table < sizeof levelsByTable; table++) {
    const uint8_t lut[42] = {levelsByTable[table], framesPerPass, 0, 0, 0, 1};
    panelCommand(PanelCommand::firstLut + table);
    sendToPanel(true, lut, sizeof lut);
  }
}

void powerOffPanel() {
  panelCommand(PanelCommand::powerOff);
  delay(1);
  waitReady();
}

void refreshPanel() {
  panelCommand(PanelCommand::refresh);
  delay(1);
  waitReady();
}

void transferToPanel(const uint8_t* oldPlane, const uint8_t* newPlane) {
  panelCommand(PanelCommand::borderAndDataInterval, {0xA9, 0x07});
  panelCommand(PanelCommand::partialIn);
  panelCommand(PanelCommand::partialWindow,
               {0, 0, (panelWidth - 1) >> 8, (panelWidth - 1) & 0xFF, 0, 0,
                (panelHeight - 1) >> 8, (panelHeight - 1) & 0xFF, 0x01});
  if (oldPlane) {
    panelCommand(PanelCommand::oldPlane);
    sendToPanel(true, oldPlane, frameBytes);
  }
  panelCommand(PanelCommand::newPlane);
  sendToPanel(true, newPlane, frameBytes);
}

void fullRefresh() {
  hardwareReset();
  panelCommand(PanelCommand::panelSetting, {0x1F});
  panelCommand(PanelCommand::cascade, {0x00});
  panelCommand(PanelCommand::powerOn);
  delay(1);
  waitReady();
  transferToPanel(shownFrame, frame);
  refreshPanel();
  powerOffPanel();
  memcpy(shownFrame, frame, frameBytes);
  configurePartialRefresh();
}

uint32_t readBigEndian(const uint8_t* bytes) {
  return (uint32_t)bytes[0] << 24 | (uint32_t)bytes[1] << 16 | (uint32_t)bytes[2] << 8 | bytes[3];
}

uint8_t paeth(uint8_t left, uint8_t above, uint8_t upperLeft) {
  const int estimate = left + above - upperLeft;
  const int toLeft = abs(estimate - left);
  const int toAbove = abs(estimate - above);
  const int toUpperLeft = abs(estimate - upperLeft);
  if (toLeft <= toAbove && toLeft <= toUpperLeft) return left;
  return toAbove <= toUpperLeft ? above : upperLeft;
}

bool decodePng(const uint8_t* png, size_t length, uint8_t* target) {
  static const uint8_t signature[8] = {137, 80, 78, 71, 13, 10, 26, 10};
  if (length < 8 || memcmp(png, signature, 8) != 0) return false;
  size_t offset = 8;
  size_t compressedLength = 0;
  bool headerMatches = false;
  while (offset + 12 <= length) {
    const uint32_t chunkLength = readBigEndian(png + offset);
    const uint8_t* type = png + offset + 4;
    const uint8_t* data = png + offset + 8;
    if (offset + 12 + chunkLength > length) return false;
    if (!memcmp(type, "IHDR", 4)) {
      headerMatches = readBigEndian(data) == panelWidth && readBigEndian(data + 4) == panelHeight &&
                      data[8] == 1 && data[9] == 0 && data[12] == 0;
    } else if (!memcmp(type, "IDAT", 4)) {
      if (compressedLength + chunkLength > bodyCapacityBytes) return false;
      memcpy(compressedBuffer + compressedLength, data, chunkLength);
      compressedLength += chunkLength;
    } else if (!memcmp(type, "IEND", 4)) {
      break;
    }
    offset += 12 + chunkLength;
  }
  if (!headerMatches) return false;
  const size_t inflatedLength = (rowBytes + 1) * panelHeight;
  if (tinfl_decompress_mem_to_mem(inflateBuffer, inflatedLength, compressedBuffer,
                                  compressedLength, TINFL_FLAG_PARSE_ZLIB_HEADER) !=
      inflatedLength) {
    return false;
  }
  for (uint16_t row = 0; row < panelHeight; row++) {
    const uint8_t filter = inflateBuffer[row * (rowBytes + 1)];
    const uint8_t* input = inflateBuffer + row * (rowBytes + 1) + 1;
    uint8_t* line = target + row * rowBytes;
    const uint8_t* lineAbove = row > 0 ? line - rowBytes : nullptr;
    for (size_t column = 0; column < rowBytes; column++) {
      const uint8_t left = column > 0 ? line[column - 1] : 0;
      const uint8_t above = lineAbove ? lineAbove[column] : 0;
      const uint8_t upperLeft = lineAbove && column > 0 ? lineAbove[column - 1] : 0;
      switch (filter) {
        case 0: line[column] = input[column]; break;
        case 1: line[column] = input[column] + left; break;
        case 2: line[column] = input[column] + above; break;
        case 3: line[column] = input[column] + ((left + above) >> 1); break;
        case 4: line[column] = input[column] + paeth(left, above, upperLeft); break;
        default: return false;
      }
    }
  }
  return true;
}

uint32_t batteryMillivolts() {
  digitalWrite(batteryEnablePin, HIGH);
  delay(5);
  const uint32_t millivolts = analogReadMilliVolts(batteryAdcPin) * 2;
  digitalWrite(batteryEnablePin, LOW);
  return millivolts;
}

bool readHeader(const String& line, const char* name, char* value, size_t capacity) {
  const size_t nameLength = strlen(name);
  if (line.length() <= nameLength || line[nameLength] != ':' ||
      strncasecmp(line.c_str(), name, nameLength) != 0) {
    return false;
  }
  String trimmed = line.substring(nameLength + 1);
  trimmed.trim();
  strlcpy(value, trimmed.c_str(), capacity);
  return true;
}

void resolveServer(const String& serverName) {
  resolvedServerName = serverName;
  serverAddress = IPAddress();
  const char* source = "dns";
  if (serverName.endsWith(mdnsSuffix)) {
    source = "mdns";
    const String host = serverName.substring(0, serverName.length() - strlen(mdnsSuffix));
    serverAddress = MDNS.queryHost(host.c_str(), mdnsTimeoutMs);
  } else {
    WiFi.hostByName(serverName.c_str(), serverAddress);
  }
  if (serverAddress == IPAddress()) {
    const String lastAddress = preferences.getString(SettingKey::lastAddress, "");
    const bool remembered = preferences.getString(SettingKey::lastServerName, "") == serverName &&
                            serverAddress.fromString(lastAddress);
    source = remembered ? "last" : "none";
  }
  Serial.printf("server_address name=%s address=%s source=%s\n", serverName.c_str(),
                serverAddress.toString().c_str(), source);
}

void rememberServerAddress() {
  const String address = serverAddress.toString();
  if (preferences.getString(SettingKey::lastServerName, "") != resolvedServerName ||
      preferences.getString(SettingKey::lastAddress, "") != address) {
    preferences.putString(SettingKey::lastServerName, resolvedServerName);
    preferences.putString(SettingKey::lastAddress, address);
  }
}

String readLine(uint32_t deadlineMs) {
  String line;
  while ((int32_t)(deadlineMs - millis()) > 0) {
    const int character = client.read();
    if (character == '\n') break;
    if (character >= 0) line += static_cast<char>(character);
    else delay(1);
  }
  return line;
}

bool requestFrame(const Request& request, Reply& reply) {
  const String serverName = preferences.getString(SettingKey::server, "");
  const String token = preferences.getString(SettingKey::token, "");
  const uint16_t port = preferences.getUShort(SettingKey::port, 0);
  if (preferences.getString(SettingKey::ssid, "").isEmpty() || serverName.isEmpty() ||
      token.isEmpty() || port == 0) {
    Serial.println("request_failed stage=setup");
    return false;
  }
  if (WiFi.status() != WL_CONNECTED) {
    Serial.printf("request_failed stage=wifi wifi=%d\n", WiFi.status());
    return false;
  }
  if (serverName != resolvedServerName || serverAddress == IPAddress()) resolveServer(serverName);
  if (serverAddress == IPAddress()) {
    Serial.printf("request_failed stage=resolve server=%s\n", serverName.c_str());
    return false;
  }
  client.stop();
  if (!client.connect(serverAddress, port, connectTimeoutMs)) {
    Serial.printf("request_failed stage=connect address=%s port=%u\n",
                  serverAddress.toString().c_str(), port);
    serverAddress = IPAddress();
    return false;
  }
  client.setNoDelay(true);
  const uint32_t millivolts = batteryMillivolts();
  const int rssi = WiFi.RSSI();
  client.printf(
      "POST /terminal HTTP/1.1\r\nHost: %s\r\nConnection: close\r\nContent-Length: %u\r\n"
      "Authorization: Bearer %s\r\nBattery-Millivolts: %lu\r\nRSSI: %d\r\n"
      "Firmware-Version: %s\r\nWake-Reason: %s\r\n\r\n%s",
      serverName.c_str(), (unsigned)strlen(request.body), token.c_str(),
      (unsigned long)millivolts, rssi, firmwareVersion, request.wakeReason, request.body);
  reply.requestOutMs = msSince(request.startUs);
  Serial.printf("request address=%s port=%u wake_reason=%s battery_mv=%lu rssi=%d\n",
                serverAddress.toString().c_str(), port, request.wakeReason,
                (unsigned long)millivolts, rssi);
  const uint32_t replyDeadlineMs = millis() + replyTimeoutMs;
  while (!client.available()) {
    if (!client.connected() || (int32_t)(replyDeadlineMs - millis()) <= 0) {
      Serial.println("request_failed stage=reply");
      client.stop();
      return false;
    }
    delay(1);
  }
  reply.firstByteMs = msSince(request.startUs);
  client.setTimeout(replyTimeoutMs);
  const String statusLine = readLine(replyDeadlineMs);
  if (sscanf(statusLine.c_str(), "HTTP/%*s %d", &reply.status) != 1) {
    Serial.println("request_failed stage=reply");
    client.stop();
    return false;
  }
  rememberServerAddress();
  size_t contentLength = 0;
  char contentLengthText[12] = "";
  while (true) {
    String line = readLine(replyDeadlineMs);
    line.trim();
    if (line.isEmpty()) break;
    if (readHeader(line, "Content-Length", contentLengthText, sizeof contentLengthText)) {
      contentLength = strtoul(contentLengthText, nullptr, 10);
    }
    readHeader(line, "Frame-Id", reply.frameId, sizeof reply.frameId);
    readHeader(line, "Refresh-Kind", reply.refreshKind, sizeof reply.refreshKind);
    readHeader(line, "Date", reply.date, sizeof reply.date);
  }
  if (reply.status == 200 && contentLength > 0 && contentLength <= bodyCapacityBytes) {
    reply.bodyLength = client.readBytes(bodyBuffer, contentLength);
  }
  reply.lastByteMs = msSince(request.startUs);
  client.stop();
  Serial.printf("reply status=%d bytes=%u frame_id=%s refresh=%s date=\"%s\"\n", reply.status,
                (unsigned)reply.bodyLength, reply.frameId, reply.refreshKind, reply.date);
  const bool complete =
      reply.status == 200 && contentLength > 0 && reply.bodyLength == contentLength;
  if (reply.status == 200 && !complete) {
    Serial.printf("request_failed stage=body content_length=%u\n", (unsigned)contentLength);
  }
  return complete;
}

void setClock(const char* httpDate) {
  struct tm calendar = {};
  if (!strptime(httpDate, "%a, %d %b %Y %H:%M:%S", &calendar)) return;
  const timeval now = {mktime(&calendar), 0};
  settimeofday(&now, nullptr);
}

bool fetchFrame(const Request& request, Reply& reply) {
  if (!requestFrame(request, reply)) return false;
  setClock(reply.date);
  const bool decoded = decodePng(bodyBuffer, reply.bodyLength, frame);
  reply.decodedMs = msSince(request.startUs);
  if (decoded) return true;
  Serial.println("decode_failed");
  return false;
}

void noteWifiFailure(arduino_event_id_t, arduino_event_info_t event) {
  const uint8_t reason = event.wifi_sta_disconnected.reason;
  if (reason == WIFI_REASON_ASSOC_LEAVE || reason == WIFI_REASON_STA_LEAVING) return;
  wifiFailureReason = reason;
  wifiFailures++;
}

void noteWifiConnection(arduino_event_id_t, arduino_event_info_t) { wifiConnections++; }

void catchUpWifiEvents() {
  wifiFailuresHandled = wifiFailures;
  wifiConnectionsHandled = wifiConnections;
}

void scheduleWifiRetry(const char* reason) {
  catchUpWifiEvents();
  Serial.printf("wifi_retry in_ms=%lu reason=%s\n", (unsigned long)wifiRetryDelayMs, reason);
  wifiNextAttemptMs = millis() + wifiRetryDelayMs;
  wifiRetryDelayMs = min(wifiRetryDelayMs * 2, longestRetryDelayMs);
  wifiState = WifiState::waiting;
}

const char* lastWifiFailureReason() {
  return WiFi.STA.disconnectReasonName(static_cast<wifi_err_reason_t>(wifiFailureReason.load()));
}

void startWifiAttempt() {
  const String ssid = preferences.getString(SettingKey::ssid, "");
  if (ssid.isEmpty()) {
    wifiState = WifiState::unconfigured;
    return;
  }
  WiFi.disconnect();
  catchUpWifiEvents();
  wifiAttemptStartMs = millis();
  wifiState = WifiState::connecting;
  const String password = preferences.getString(SettingKey::password, "");
  if (WiFi.begin(ssid.c_str(), password.c_str()) == WL_CONNECT_FAILED) {
    scheduleWifiRetry("BEGIN_FAILED");
  }
}

void keepWifiUp() {
  if (wifiSettingsChanged.exchange(false)) {
    WiFi.disconnect();
    catchUpWifiEvents();
    wifiRetryDelayMs = firstRetryDelayMs;
    wifiNextAttemptMs = millis();
    wifiState = WifiState::waiting;
  }
  const bool failed = wifiFailures != wifiFailuresHandled;
  if (wifiState == WifiState::up) {
    if (failed || WiFi.status() != WL_CONNECTED) scheduleWifiRetry(lastWifiFailureReason());
  } else if (wifiConnections != wifiConnectionsHandled) {
    catchUpWifiEvents();
    wifiState = WifiState::up;
    wifiRetryDelayMs = firstRetryDelayMs;
    Serial.printf("wifi_up ip=%s channel=%d rssi=%d\n", WiFi.localIP().toString().c_str(),
                  WiFi.channel(), WiFi.RSSI());
    const String serverName = preferences.getString(SettingKey::server, "");
    if (!serverName.isEmpty()) resolveServer(serverName);
  } else if (wifiState == WifiState::waiting) {
    if ((int32_t)(millis() - wifiNextAttemptMs) >= 0) startWifiAttempt();
  } else if (wifiState == WifiState::connecting) {
    if (failed) {
      scheduleWifiRetry(lastWifiFailureReason());
    } else if (millis() - wifiAttemptStartMs > wifiAttemptTimeoutMs) {
      scheduleWifiRetry("ATTEMPT_TIMEOUT");
    }
  }
}

void networkTask(void*) {
  Request request;
  bool holdingRequest = false;
  while (true) {
    keepWifiUp();
    if (holdingRequest) delay(networkPollMs);
    else holdingRequest = xQueueReceive(requests, &request, pdMS_TO_TICKS(networkPollMs));
    const bool wifiPending =
        wifiState == WifiState::waiting || wifiState == WifiState::connecting;
    if (!holdingRequest || (request.waitsForWifi && wifiPending)) continue;
    holdingRequest = false;
    Reply reply;
    reply.answered = fetchFrame(request, reply);
    xQueueSend(replies, &reply, portMAX_DELAY);
  }
}

void requestCurrentFrame(const char* wakeReason) {
  frameUnanswered = true;
  pendingRequest = Request();
  strlcpy(pendingRequest.wakeReason, wakeReason, sizeof pendingRequest.wakeReason);
  pendingRequest.startUs = micros();
  pendingRequest.waitsForWifi = true;
  xQueueSend(requests, &pendingRequest, 0);
}

void showCurrentFrame(const Reply& reply) {
  if (reply.answered) {
    fullRefresh();
    strlcpy(shownFrameId, reply.frameId, sizeof shownFrameId);
    Serial.printf("shown frame_id=%s visible_ms=%.1f\n", shownFrameId,
                  msSince(pendingRequest.startUs));
  }
  frameUnanswered = false;
  Serial.printf("ready firmware=%s\n", firmwareVersion);
}

void sendNextPress(uint32_t keyEdgeUs) {
  frameUnanswered = true;
  panelCommand(PanelCommand::powerOn);
  pendingRequest = Request();
  pendingRequest.sequence = preferences.getUInt(SettingKey::sequence, 0) + 1;
  preferences.putUInt(SettingKey::sequence, pendingRequest.sequence);
  strlcpy(pendingRequest.wakeReason, "key", sizeof pendingRequest.wakeReason);
  snprintf(pendingRequest.body, sizeof pendingRequest.body,
           "sequence=%lu frame=%s key=next stop= unix-seconds=%ld\n",
           (unsigned long)pendingRequest.sequence, shownFrameId, (long)time(nullptr));
  pendingRequest.startUs = keyEdgeUs;
  xQueueSend(requests, &pendingRequest, 0);
}

void showPress(const Reply& reply) {
  const uint32_t keyEdgeUs = pendingRequest.startUs;
  const bool answered = reply.answered;
  waitReady();
  const float powerReadyMs = msSince(keyEdgeUs);
  const bool partial = answered && shownFrameId[0] && strcmp(reply.refreshKind, "partial") == 0;
  float transferredMs = 0;
  float visibleMs = 0;
  float secondPassMs = 0;
  if (partial) {
    transferToPanel(controllerHoldsShownFrame ? nullptr : shownFrame, frame);
    transferredMs = msSince(keyEdgeUs);
    refreshPanel();
    visibleMs = msSince(keyEdgeUs);
    strlcpy(shownFrameId, reply.frameId, sizeof shownFrameId);
    frameUnanswered = false;
    transferToPanel(shownFrame, frame);
    refreshPanel();
    secondPassMs = msSince(keyEdgeUs);
    memcpy(shownFrame, frame, frameBytes);
    controllerHoldsShownFrame = true;
  }
  powerOffPanel();
  if (answered && !partial) {
    fullRefresh();
    visibleMs = msSince(keyEdgeUs);
    strlcpy(shownFrameId, reply.frameId, sizeof shownFrameId);
  }
  frameUnanswered = false;
  if (!answered) {
    Serial.printf("press_failed sequence=%lu status=%d\n", (unsigned long)pendingRequest.sequence,
                  reply.status);
    return;
  }
  Serial.printf(
      "press sequence=%lu frame_id=%s refresh=%s bytes=%u request_out_ms=%.1f "
      "first_byte_ms=%.1f last_byte_ms=%.1f decoded_ms=%.1f power_ready_ms=%.1f "
      "transferred_ms=%.1f visible_ms=%.1f second_pass_ms=%.1f\n",
      (unsigned long)pendingRequest.sequence, shownFrameId, partial ? "partial" : "full",
      (unsigned)reply.bodyLength, reply.requestOutMs, reply.firstByteMs, reply.lastByteMs,
      reply.decodedMs, powerReadyMs, transferredMs, visibleMs, secondPassMs);
}

void handleNextEdge() {
  if (!frame) {
    Serial.println("press_ignored key=next reason=panel");
    return;
  }
  if (frameUnanswered || nextQueued) {
    Serial.println("press_ignored key=next reason=unanswered");
    return;
  }
  nextQueued = true;
  nextEdgeUs = micros();
}

void handleLine(char* line, bool pressesOnly) {
  char* argument = strchr(line, ' ');
  if (argument) *argument++ = '\0';
  else argument = line + strlen(line);
  const char* command = line;
  if (pressesOnly && strcmp(command, "press") != 0) {
    Serial.printf("busy command=%s\n", command);
    return;
  }
  if (strcmp(command, "wifi") == 0) {
    char* separator = strchr(argument, '\t');
    if (!separator) {
      Serial.println("wifi_usage wifi <ssid><TAB><password>");
      return;
    }
    *separator = '\0';
    preferences.putString(SettingKey::ssid, argument);
    preferences.putString(SettingKey::password, separator + 1);
    wifiSettingsChanged = true;
    Serial.println("wifi stored");
  } else if (strcmp(command, "server") == 0) {
    char name[64];
    unsigned port = 0;
    if (sscanf(argument, "%63s %u", name, &port) != 2 || port == 0 || port > 65535) {
      Serial.println("server_usage server <name> <port>");
      return;
    }
    preferences.putString(SettingKey::server, name);
    preferences.putUShort(SettingKey::port, port);
    Serial.printf("server name=%s port=%u\n", name, port);
  } else if (strcmp(command, "token") == 0) {
    preferences.putString(SettingKey::token, argument);
    Serial.printf("token stored length=%u\n", (unsigned)strlen(argument));
  } else if (strcmp(command, "press") == 0) {
    if (strcmp(argument, "next") == 0) handleNextEdge();
    else Serial.println("press_usage press next");
  } else if (strcmp(command, "status") == 0) {
    Serial.printf(
        "status firmware=%s wifi=%d ip=%s rssi=%d server=%s port=%u token_length=%u "
        "frame_id=%s sequence=%lu unix=%ld\n",
        firmwareVersion, WiFi.status(), WiFi.localIP().toString().c_str(), WiFi.RSSI(),
        preferences.getString(SettingKey::server, "").c_str(),
        preferences.getUShort(SettingKey::port, 0),
        (unsigned)preferences.getString(SettingKey::token, "").length(), shownFrameId,
        (unsigned long)preferences.getUInt(SettingKey::sequence, 0), (long)time(nullptr));
  } else {
    Serial.printf("unknown command=%s\n", command);
  }
}

void readSerialLines(bool pressesOnly) {
  while (Serial.available()) {
    const char character = Serial.read();
    if (character == '\r') continue;
    if (character == '\n') {
      lineBuffer[lineLength] = '\0';
      if (lineLength > 0) handleLine(lineBuffer, pressesOnly);
      lineLength = 0;
    } else if (lineLength < sizeof lineBuffer - 1) {
      lineBuffer[lineLength++] = character;
    }
  }
}

void pollInput(bool pressesOnly) {
  readSerialLines(pressesOnly);
  const uint32_t nowMs = millis();
  const bool down = digitalRead(nextKeyPin) == LOW;
  if (down == nextKeyDown || nowMs - nextKeyChangeMs < debounceMs) return;
  nextKeyDown = down;
  nextKeyChangeMs = nowMs;
  if (down) handleNextEdge();
}

bool beginPanel() {
  if (!display.begin()) {
    Serial.println(display.lastResult().message);
    return false;
  }
  frame = static_cast<Panel_EPaper&>(display.panel()).frameBuffer();
  display.driverPtr()->bus().end();
  pinMode(chipSelectPin, OUTPUT);
  pinMode(dataCommandPin, OUTPUT);
  pinMode(resetPin, OUTPUT);
  pinMode(busyPin, INPUT);
  digitalWrite(chipSelectPin, HIGH);
  SPI.begin(clockPin, misoPin, mosiPin, -1);
  return true;
}

void setup() {
  Serial.setTxBufferSize(serialTransmitBufferBytes);
  Serial.begin(115200);
  requests = xQueueCreate(1, sizeof(Request));
  replies = xQueueCreate(1, sizeof(Reply));
  pinMode(batteryEnablePin, OUTPUT);
  pinMode(nextKeyPin, INPUT_PULLUP);
  preferences.begin("evey");
  shownFrame = static_cast<uint8_t*>(ps_malloc(frameBytes));
  bodyBuffer = static_cast<uint8_t*>(ps_malloc(bodyCapacityBytes));
  compressedBuffer = static_cast<uint8_t*>(ps_malloc(bodyCapacityBytes));
  inflateBuffer = static_cast<uint8_t*>(ps_malloc((rowBytes + 1) * panelHeight));
  if (!shownFrame || !bodyBuffer || !compressedBuffer || !inflateBuffer || !beginPanel()) {
    Serial.println("setup_failed stage=panel");
    return;
  }
  memset(shownFrame, 0xFF, frameBytes);
  WiFi.onEvent(noteWifiFailure, ARDUINO_EVENT_WIFI_STA_DISCONNECTED);
  WiFi.onEvent(noteWifiConnection, ARDUINO_EVENT_WIFI_STA_GOT_IP);
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);
  WiFi.setAutoReconnect(false);
  MDNS.begin("evey-terminal");
  xTaskCreatePinnedToCore(networkTask, "network", networkStackBytes, nullptr, 1, nullptr,
                          networkCore);
  requestCurrentFrame("boot");
}

void loop() {
  pollInput(false);
  Reply reply;
  if (xQueueReceive(replies, &reply, 0) == pdTRUE) {
    if (pendingRequest.sequence == 0) showCurrentFrame(reply);
    else showPress(reply);
  }
  if (!nextQueued) return;
  nextQueued = false;
  sendNextPress(nextEdgeUs);
}
