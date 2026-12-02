#include <Seeed_GFX.h>
#include <panel/Panel_EPaper.h>
#include <font/GFXFF/FreeSansBold18pt7b.h>
#include <WiFi.h>
#include <Preferences.h>
#include <esp_pm.h>
#include <esp_sleep.h>
#include <esp_timer.h>
#include <miniz.h>
#include <initializer_list>

Seeed_GFX display(Seeed_Product::reTerminal_E1001);
Preferences preferences;
WiFiClient client;

constexpr uint8_t clockPin = 7;
constexpr uint8_t misoPin = 8;
constexpr uint8_t mosiPin = 9;
constexpr uint8_t chipSelectPin = 10;
constexpr uint8_t dataCommandPin = 11;
constexpr uint8_t resetPin = 12;
constexpr uint8_t busyPin = 13;
constexpr uint8_t buzzerPin = 45;
constexpr uint32_t buzzerFrequencyHz = 2700;
constexpr uint32_t beepDurationMs = 60;
constexpr uint32_t debounceMs = 40;
constexpr uint16_t panelWidth = 800;
constexpr uint16_t panelHeight = 480;
constexpr size_t rowBytes = panelWidth / 8;
constexpr size_t frameBytes = rowBytes * panelHeight;
constexpr size_t bodyCapacityBytes = 64 * 1024;
constexpr uint32_t busyTimeoutUs = 30000000;
constexpr uint32_t spiClockHz = 10000000;
constexpr uint8_t framesPerPass = 20;
constexpr uint8_t partialFrameRate = 0x0C;
constexpr uint32_t networkTimeoutMs = 5000;
constexpr uint32_t wifiTimeoutMs = 20000;
constexpr uint32_t wakePlanMagic = 0xE7E10021;

namespace Command {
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

struct Region {
  uint16_t y;
  uint16_t height;
  size_t offset() const { return y * rowBytes; }
  size_t length() const { return height * rowBytes; }
};
constexpr Region fullRegion = {0, panelHeight};
constexpr Region timerRegion = {384, 96};

struct Key {
  uint8_t pin;
  bool pressed;
  uint32_t lastChangeMs;
};
Key leftKey = {5, false, 0};
Key middleKey = {4, false, 0};
Key rightKey = {3, false, 0};

struct WakePlan {
  uint32_t magic;
  bool fast;
  bool usePsk;
  uint8_t channel;
  uint8_t bssid[6];
  uint32_t ip, gateway, subnet, dns;
  char shownName[16];
  char nextName[16];
};
RTC_DATA_ATTR WakePlan wakePlan;

struct Fetched {
  float connectMs = 0, requestOutMs = 0, firstByteMs = 0, lastByteMs = 0;
  size_t bodyLength = 0;
};

uint8_t* frame = nullptr;
uint8_t* shownFrame = nullptr;
uint8_t* priorFrame = nullptr;
uint8_t* bodyBuffer = nullptr;
uint8_t* compressedBuffer = nullptr;
uint8_t* inflateBuffer = nullptr;
bool controllerHoldsShownFrame = false;
char currentStep[16] = "step-b";
char label[48] = "";
char serverHost[40] = "";
uint16_t serverPort = 8021;
char lineBuffer[256];
size_t lineLength = 0;
uint32_t ticksEndMs = 0;
uint32_t nextTickMs = 0;
uint32_t maxTickLateMs = 0;

SET_LOOP_TASK_STACK_SIZE(32 * 1024);

float msSince(uint32_t startUs) { return (micros() - startUs) / 1000.0f; }
float msSinceBoot() { return esp_timer_get_time() / 1000.0f; }

void send(bool isData, const uint8_t* bytes, size_t length) {
  digitalWrite(dataCommandPin, isData ? HIGH : LOW);
  SPI.beginTransaction(SPISettings(spiClockHz, MSBFIRST, SPI_MODE0));
  digitalWrite(chipSelectPin, LOW);
  SPI.writeBytes(bytes, length);
  digitalWrite(chipSelectPin, HIGH);
  SPI.endTransaction();
}

void command(uint8_t code, std::initializer_list<uint8_t> data = {}) {
  send(false, &code, 1);
  if (data.size() > 0) send(true, data.begin(), data.size());
}

void waitReady() {
  const uint32_t startUs = micros();
  while (digitalRead(busyPin) == LOW && micros() - startUs < busyTimeoutUs) {
  }
}

void hardwareReset() {
  digitalWrite(resetPin, LOW);
  delay(10);
  digitalWrite(resetPin, HIGH);
  delay(10);
  waitReady();
  controllerHoldsShownFrame = false;
}

void initPartialLut() {
  hardwareReset();
  command(Command::panelSetting, {0x3F});
  command(Command::powerSetting, {0x07, 0x17, 0x3F, 0x3F, 0x09});
  command(Command::boosterSoftStart, {0x17, 0x17, 0x28, 0x17});
  command(Command::frameRate, {partialFrameRate});
  command(Command::vcomDc, {0x16});
  command(Command::resolution,
          {panelWidth >> 8, panelWidth & 0xFF, panelHeight >> 8, panelHeight & 0xFF});
  const uint8_t levelsByTable[] = {0x00, 0x00, 0x80, 0x40, 0x00, 0x00};
  for (uint8_t table = 0; table < sizeof levelsByTable; table++) {
    const uint8_t lut[42] = {levelsByTable[table], framesPerPass, 0, 0, 0, 1};
    command(Command::firstLut + table);
    send(true, lut, sizeof lut);
  }
}

void powerOnAndWait() {
  command(Command::powerOn);
  delay(1);
  waitReady();
}

void powerOff() {
  command(Command::powerOff);
  delay(1);
  waitReady();
}

void transfer(const Region& region, const uint8_t* oldPlane, const uint8_t* newPlane) {
  const uint16_t lastY = region.y + region.height - 1;
  command(Command::borderAndDataInterval, {0xA9, 0x07});
  command(Command::partialIn);
  command(Command::partialWindow, {0, 0, (panelWidth - 1) >> 8, (panelWidth - 1) & 0xFF,
                                   (uint8_t)(region.y >> 8), (uint8_t)(region.y & 0xFF),
                                   (uint8_t)(lastY >> 8), (uint8_t)(lastY & 0xFF), 0x01});
  if (oldPlane) {
    command(Command::oldPlane);
    send(true, oldPlane + region.offset(), region.length());
  }
  command(Command::newPlane);
  send(true, newPlane + region.offset(), region.length());
}

void refreshPanel() {
  command(Command::refresh);
  delay(1);
  waitReady();
}

void fullRefresh() {
  hardwareReset();
  command(Command::panelSetting, {0x1F});
  command(Command::cascade, {0x00});
  powerOnAndWait();
  transfer(fullRegion, shownFrame, frame);
  const uint32_t refreshStartUs = micros();
  refreshPanel();
  const float refreshMs = msSince(refreshStartUs);
  powerOff();
  memcpy(shownFrame, frame, frameBytes);
  initPartialLut();
  Serial.printf("full_refresh refresh_ms=%.1f\n", refreshMs);
}

void drawLabel() {
  if (!label[0]) return;
  display.setFreeFont(&FreeSansBold18pt7b);
  const int16_t labelWidth = display.textWidth(label) + 24;
  display.fillRect(panelWidth - labelWidth, 0, labelWidth, 40, TFT_BLACK);
  display.setTextColor(TFT_WHITE);
  display.setTextDatum(MR_DATUM);
  display.drawString(label, panelWidth - 12, 20);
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

bool decodePng(const uint8_t* png, size_t length, uint8_t* target, const Region& region) {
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
      headerMatches = readBigEndian(data) == panelWidth && readBigEndian(data + 4) == region.height &&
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
  const size_t inflatedLength = (rowBytes + 1) * region.height;
  if (tinfl_decompress_mem_to_mem(inflateBuffer, inflatedLength, compressedBuffer,
                                  compressedLength, TINFL_FLAG_PARSE_ZLIB_HEADER) !=
      inflatedLength) {
    return false;
  }
  uint8_t* output = target + region.offset();
  for (uint16_t row = 0; row < region.height; row++) {
    const uint8_t filter = inflateBuffer[row * (rowBytes + 1)];
    const uint8_t* input = inflateBuffer + row * (rowBytes + 1) + 1;
    uint8_t* line = output + row * rowBytes;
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

bool fetchOnce(const char* path, uint32_t startUs, Fetched& fetched) {
  if (!client.connected()) {
    client.stop();
    if (!client.connect(serverHost, serverPort, networkTimeoutMs)) return false;
    client.setNoDelay(true);
    fetched.connectMs = msSince(startUs);
  }
  client.printf("GET %s HTTP/1.1\r\nHost: frame-server\r\n\r\n", path);
  fetched.requestOutMs = msSince(startUs);
  const uint32_t waitStartMs = millis();
  while (!client.available()) {
    if (!client.connected() || millis() - waitStartMs > networkTimeoutMs) return false;
  }
  fetched.firstByteMs = msSince(startUs);
  client.setTimeout(networkTimeoutMs);
  size_t contentLength = 0;
  const String status = client.readStringUntil('\n');
  if (!status.startsWith("HTTP/1.1 200")) return false;
  while (true) {
    String header = client.readStringUntil('\n');
    header.trim();
    if (header.isEmpty()) break;
    header.toLowerCase();
    if (header.startsWith("content-length:")) contentLength = header.substring(15).toInt();
  }
  if (contentLength == 0 || contentLength > bodyCapacityBytes) return false;
  size_t received = 0;
  const uint32_t bodyStartMs = millis();
  while (received < contentLength) {
    const int count = client.read(bodyBuffer + received, contentLength - received);
    if (count > 0) {
      received += count;
    } else if (!client.connected() || millis() - bodyStartMs > networkTimeoutMs) {
      return false;
    }
  }
  fetched.lastByteMs = msSince(startUs);
  fetched.bodyLength = received;
  return true;
}

bool fetch(const char* path, uint32_t startUs, Fetched& fetched) {
  if (fetchOnce(path, startUs, fetched)) return true;
  client.stop();
  fetched = Fetched();
  return fetchOnce(path, startUs, fetched);
}

bool fetchFrame(const char* name, const Region& region, bool png, uint32_t delayMs,
                uint32_t startUs, uint8_t* target, Fetched& fetched, float& decodedMs) {
  char path[64];
  snprintf(path, sizeof path, "/%s.%s?delay=%lu", name, png ? "png" : "bin",
           (unsigned long)delayMs);
  if (!fetch(path, startUs, fetched)) return false;
  bool decoded;
  if (png) {
    decoded = decodePng(bodyBuffer, fetched.bodyLength, target, region);
  } else {
    decoded = fetched.bodyLength == region.length();
    if (decoded) memcpy(target + region.offset(), bodyBuffer, region.length());
  }
  decodedMs = msSince(startUs);
  return decoded;
}

void press(bool png, bool timerOnly, uint32_t delayMs, uint32_t keyEdgeUs) {
  const Region& region = timerOnly ? timerRegion : fullRegion;
  const char* nextStep = strcmp(currentStep, "step-a") == 0 ? "step-b" : "step-a";
  char name[24];
  snprintf(name, sizeof name, "%s%s", nextStep, timerOnly ? "-timer" : "");
  command(Command::powerOn);
  Fetched fetched;
  float decodedMs = 0;
  if (!fetchFrame(name, region, png, delayMs, keyEdgeUs, frame, fetched, decodedMs)) {
    waitReady();
    powerOff();
    Serial.printf("press_failed name=%s wifi=%d\n", name, WiFi.status());
    return;
  }
  if (!timerOnly) drawLabel();
  const float labelledMs = msSince(keyEdgeUs);
  waitReady();
  const float powerReadyMs = msSince(keyEdgeUs);
  memcpy(priorFrame + region.offset(), shownFrame + region.offset(), region.length());
  transfer(region, controllerHoldsShownFrame ? nullptr : shownFrame, frame);
  const float transferredMs = msSince(keyEdgeUs);
  refreshPanel();
  const float visibleMs = msSince(keyEdgeUs);
  memcpy(shownFrame + region.offset(), frame + region.offset(), region.length());
  controllerHoldsShownFrame = true;
  transfer(region, priorFrame, frame);
  refreshPanel();
  const float secondPassMs = msSince(keyEdgeUs);
  powerOff();
  strcpy(currentStep, nextStep);
  Serial.printf(
      "press name=%s format=%s delay_ms=%lu bytes=%u connect_ms=%.1f request_out_ms=%.1f "
      "first_byte_ms=%.1f last_byte_ms=%.1f decoded_ms=%.1f labelled_ms=%.1f "
      "power_ready_ms=%.1f transferred_ms=%.1f visible_ms=%.1f second_pass_ms=%.1f "
      "rssi=%d\n",
      name, png ? "png" : "bin", (unsigned long)delayMs, (unsigned)fetched.bodyLength,
      fetched.connectMs, fetched.requestOutMs, fetched.firstByteMs, fetched.lastByteMs,
      decodedMs, labelledMs, powerReadyMs, transferredMs, visibleMs, secondPassMs,
      WiFi.RSSI());
}

void show(const char* name) {
  Fetched fetched;
  float decodedMs = 0;
  if (!fetchFrame(name, fullRegion, true, 0, micros(), frame, fetched, decodedMs)) {
    Serial.printf("show_failed name=%s\n", name);
    return;
  }
  drawLabel();
  if (strncmp(name, "step-", 5) == 0) strlcpy(currentStep, name, sizeof currentStep);
  fullRefresh();
  Serial.printf("shown name=%s bytes=%u\n", name, (unsigned)fetched.bodyLength);
}

void onWifiEvent(WiFiEvent_t event, WiFiEventInfo_t info) {
  if (event == ARDUINO_EVENT_WIFI_STA_DISCONNECTED) {
    Serial.printf("wifi_event disconnected reason=%u at_ms=%.1f\n",
                  info.wifi_sta_disconnected.reason, msSinceBoot());
  } else if (event == ARDUINO_EVENT_WIFI_STA_CONNECTED) {
    Serial.printf("wifi_event associated at_ms=%.1f\n", msSinceBoot());
  } else if (event == ARDUINO_EVENT_WIFI_STA_GOT_IP) {
    Serial.printf("wifi_event got_ip at_ms=%.1f\n", msSinceBoot());
  }
}

bool waitForWifi() {
  const uint32_t startMs = millis();
  while (WiFi.status() != WL_CONNECTED) {
    if (millis() - startMs > wifiTimeoutMs) return false;
    delay(1);
  }
  return true;
}

void startWifi() {
  const String ssid = preferences.getString("ssid", "");
  if (ssid.isEmpty()) {
    Serial.println("wifi_missing send: wifi <ssid><TAB><password>");
    return;
  }
  WiFi.begin(ssid.c_str(), preferences.getString("password", "").c_str());
}

void beginPanel() {
  if (!display.begin()) {
    Serial.println(display.lastResult().message);
    return;
  }
  frame = static_cast<Panel_EPaper&>(display.panel()).frameBuffer();
  display.driverPtr()->bus().end();
  pinMode(chipSelectPin, OUTPUT);
  pinMode(dataCommandPin, OUTPUT);
  pinMode(resetPin, OUTPUT);
  pinMode(busyPin, INPUT);
  digitalWrite(chipSelectPin, HIGH);
  SPI.begin(clockPin, misoPin, mosiPin, -1);
}

void allocateBuffers() {
  shownFrame = static_cast<uint8_t*>(ps_malloc(frameBytes));
  priorFrame = static_cast<uint8_t*>(ps_malloc(frameBytes));
  bodyBuffer = static_cast<uint8_t*>(ps_malloc(bodyCapacityBytes));
  compressedBuffer = static_cast<uint8_t*>(ps_malloc(bodyCapacityBytes));
  inflateBuffer = static_cast<uint8_t*>(ps_malloc((rowBytes + 1) * panelHeight));
  memset(shownFrame, 0xFF, frameBytes);
}

void wakeFromSleep() {
  const float appStartMs = msSinceBoot();
  const String ssid = preferences.getString("ssid", "");
  const String password = preferences.getString(wakePlan.usePsk ? "psk" : "password", "");
  if (wakePlan.fast) {
    WiFi.config(IPAddress(wakePlan.ip), IPAddress(wakePlan.gateway), IPAddress(wakePlan.subnet),
                IPAddress(wakePlan.dns));
    WiFi.begin(ssid.c_str(), password.c_str(), wakePlan.channel, wakePlan.bssid);
  } else {
    WiFi.begin(ssid.c_str(), password.c_str());
  }
  const float wifiStartedMs = msSinceBoot();
  beginPanel();
  initPartialLut();
  command(Command::powerOn);
  const float panelReadyMs = msSinceBoot();
  const bool connected = waitForWifi();
  const float wifiMs = msSinceBoot();
  Fetched fetched;
  float decodedMs = 0;
  const bool fetchedBoth =
      connected &&
      fetchFrame(wakePlan.shownName, fullRegion, true, 0, micros(), shownFrame, fetched,
                 decodedMs) &&
      fetchFrame(wakePlan.nextName, fullRegion, true, 0, micros(), frame, fetched, decodedMs);
  const float fetchedMs = msSinceBoot();
  waitReady();
  transfer(fullRegion, shownFrame, frame);
  refreshPanel();
  const float visibleMs = msSinceBoot();
  transfer(fullRegion, shownFrame, frame);
  refreshPanel();
  powerOff();
  memcpy(shownFrame, frame, frameBytes);
  controllerHoldsShownFrame = true;
  strlcpy(currentStep, wakePlan.nextName, sizeof currentStep);
  wakePlan.magic = 0;
  Serial.printf(
      "wake mode=%s ok=%d app_start_ms=%.1f wifi_started_ms=%.1f panel_ready_ms=%.1f "
      "wifi_ms=%.1f fetched_ms=%.1f visible_ms=%.1f printed_ms=%.1f\n",
      wakePlan.usePsk ? "psk" : wakePlan.fast ? "fast" : "plain", connected && fetchedBoth, appStartMs, wifiStartedMs,
      panelReadyMs, wifiMs, fetchedMs, visibleMs, msSinceBoot());
}

void sleepFor(uint32_t seconds, bool fast, bool usePsk) {
  wakePlan.magic = wakePlanMagic;
  wakePlan.fast = fast;
  wakePlan.usePsk = usePsk;
  wakePlan.channel = WiFi.channel();
  memcpy(wakePlan.bssid, WiFi.BSSID(), 6);
  wakePlan.ip = WiFi.localIP();
  wakePlan.gateway = WiFi.gatewayIP();
  wakePlan.subnet = WiFi.subnetMask();
  wakePlan.dns = WiFi.dnsIP();
  strlcpy(wakePlan.shownName, currentStep, sizeof wakePlan.shownName);
  strlcpy(wakePlan.nextName, strcmp(currentStep, "step-a") == 0 ? "step-b" : "step-a",
          sizeof wakePlan.nextName);
  Serial.printf("sleeping seconds=%lu mode=%s\n", (unsigned long)seconds,
                usePsk ? "psk" : fast ? "fast" : "plain");
  Serial.flush();
  WiFi.disconnect();
  delay(20);
  esp_sleep_enable_timer_wakeup((uint64_t)seconds * 1000000);
  esp_deep_sleep_start();
}

void probeLightSleep() {
  esp_pm_config_t lightSleepConfig = {
      .max_freq_mhz = 240, .min_freq_mhz = 80, .light_sleep_enable = true};
  Serial.printf("lightsleep result=%s\n", esp_err_to_name(esp_pm_configure(&lightSleepConfig)));
}

void setPowerSave(const char* mode) {
  wifi_ps_type_t type = WIFI_PS_MIN_MODEM;
  if (strcmp(mode, "none") == 0) type = WIFI_PS_NONE;
  if (strcmp(mode, "max") == 0) type = WIFI_PS_MAX_MODEM;
  const bool accepted = WiFi.setSleep(type);
  Serial.printf("powersave mode=%s accepted=%d\n", mode, accepted);
}

void handleLine(char* line) {
  const uint32_t receivedUs = micros();
  char* argument = strchr(line, ' ');
  if (argument) *argument++ = '\0';
  const char* rest = argument ? argument : "";
  if (strcmp(line, "wifi") == 0) {
    char* separator = strchr(argument ? argument : line, '\t');
    if (!argument || !separator) {
      Serial.println("wifi_usage wifi <ssid><TAB><password>");
      return;
    }
    *separator = '\0';
    preferences.putString("ssid", argument);
    preferences.putString("password", separator + 1);
    Serial.println("wifi stored");
    WiFi.disconnect();
    startWifi();
    Serial.printf("wifi connected=%d\n", waitForWifi());
  } else if (strcmp(line, "pin") == 0) {
    uint8_t bssid[6];
    memcpy(bssid, WiFi.BSSID(), sizeof bssid);
    WiFi.disconnect();
    delay(100);
    WiFi.begin(preferences.getString("ssid", "").c_str(),
               preferences.getString("password", "").c_str(), 0, bssid);
    const bool connected = waitForWifi();
    Serial.printf("pinned connected=%d channel=%d rssi=%d\n", connected, WiFi.channel(),
                  WiFi.RSSI());
  } else if (strcmp(line, "psk") == 0) {
    preferences.putString("psk", rest);
    Serial.printf("psk stored length=%u\n", (unsigned)strlen(rest));
  } else if (strcmp(line, "server") == 0) {
    char host[40];
    unsigned port = 8021;
    if (sscanf(rest, "%39s %u", host, &port) >= 1) {
      strlcpy(serverHost, host, sizeof serverHost);
      serverPort = port;
      preferences.putString("server", serverHost);
      preferences.putUShort("port", serverPort);
      client.stop();
    }
    Serial.printf("server host=%s port=%u\n", serverHost, serverPort);
  } else if (strcmp(line, "status") == 0) {
    Serial.printf("status wifi=%d ip=%s channel=%d rssi=%d server=%s:%u\n", WiFi.status(),
                  WiFi.localIP().toString().c_str(), WiFi.channel(), WiFi.RSSI(), serverHost,
                  serverPort);
  } else if (strcmp(line, "powersave") == 0) {
    setPowerSave(rest);
  } else if (strcmp(line, "press") == 0) {
    char format[8] = "png", region[8] = "full";
    unsigned long delayMs = 0;
    sscanf(rest, "%7s %7s %lu", format, region, &delayMs);
    press(strcmp(format, "png") == 0, strcmp(region, "timer") == 0, delayMs, receivedUs);
  } else if (strcmp(line, "show") == 0) {
    show(rest);
  } else if (strcmp(line, "label") == 0) {
    strlcpy(label, rest, sizeof label);
    Serial.printf("label text=%s\n", label);
  } else if (strcmp(line, "clean") == 0) {
    fullRefresh();
  } else if (strcmp(line, "sleep") == 0) {
    unsigned long seconds = 5;
    char mode[8] = "fast";
    sscanf(rest, "%lu %7s", &seconds, mode);
    sleepFor(seconds, strcmp(mode, "plain") != 0, strcmp(mode, "psk") == 0);
  } else if (strcmp(line, "lightsleep") == 0) {
    probeLightSleep();
  } else if (strcmp(line, "ticks") == 0) {
    const uint32_t seconds = atoi(rest);
    ticksEndMs = millis() + seconds * 1000;
    nextTickMs = millis() + 1000;
    maxTickLateMs = 0;
    Serial.printf("ticks seconds=%lu\n", (unsigned long)seconds);
  } else {
    Serial.printf("unknown command=%s\n", line);
  }
}

void readSerialLines() {
  while (Serial.available()) {
    const char character = Serial.read();
    if (character == '\r') continue;
    if (character == '\n') {
      lineBuffer[lineLength] = '\0';
      if (lineLength > 0) handleLine(lineBuffer);
      lineLength = 0;
    } else if (lineLength < sizeof lineBuffer - 1) {
      lineBuffer[lineLength++] = character;
    }
  }
}

void runTicks() {
  if (ticksEndMs == 0) return;
  const uint32_t nowMs = millis();
  if ((int32_t)(nowMs - nextTickMs) < 0) return;
  const uint32_t lateMs = nowMs - nextTickMs;
  maxTickLateMs = max(maxTickLateMs, lateMs);
  Serial.printf("tick remaining_s=%ld late_ms=%lu wifi=%d\n",
                (long)((int32_t)(ticksEndMs - nowMs) / 1000), (unsigned long)lateMs,
                WiFi.status());
  nextTickMs += 1000;
  if ((int32_t)(nowMs - ticksEndMs) >= 0) {
    for (int ring = 0; ring < 3; ring++) {
      tone(buzzerPin, buzzerFrequencyHz, 200);
      delay(400);
    }
    Serial.printf("ticks_done max_late_ms=%lu\n", (unsigned long)maxTickLateMs);
    ticksEndMs = 0;
  }
}

bool pressedNow(Key& key, uint32_t nowMs) {
  const bool pressed = digitalRead(key.pin) == LOW;
  if (pressed == key.pressed || nowMs - key.lastChangeMs < debounceMs) return false;
  key.pressed = pressed;
  key.lastChangeMs = nowMs;
  return pressed;
}

void setup() {
  Serial.begin(115200);
  for (Key* key : {&leftKey, &middleKey, &rightKey}) pinMode(key->pin, INPUT_PULLUP);
  preferences.begin("evey-proto");
  strlcpy(serverHost, preferences.getString("server", "").c_str(), sizeof serverHost);
  serverPort = preferences.getUShort("port", 8021);
  allocateBuffers();
  WiFi.onEvent(onWifiEvent);
  WiFi.mode(WIFI_STA);
  if (esp_sleep_get_wakeup_cause() == ESP_SLEEP_WAKEUP_TIMER && wakePlan.magic == wakePlanMagic) {
    wakeFromSleep();
    return;
  }
  startWifi();
  const uint32_t beginStartUs = micros();
  beginPanel();
  const float beginMs = msSince(beginStartUs);
  display.fillScreen(TFT_WHITE);
  Serial.printf("boot gfx_begin_ms=%.1f white_byte=0x%02X wifi_connected=%d\n", beginMs, frame[0],
                waitForWifi());
  fullRefresh();
}

void loop() {
  const uint32_t nowMs = millis();
  const uint32_t nowUs = micros();
  readSerialLines();
  runTicks();
  if (pressedNow(rightKey, nowMs)) {
    tone(buzzerPin, buzzerFrequencyHz, beepDurationMs);
    press(true, false, 0, nowUs);
  }
  if (pressedNow(middleKey, nowMs)) {
    tone(buzzerPin, buzzerFrequencyHz, beepDurationMs);
    show("grid-15");
  }
  if (pressedNow(leftKey, nowMs)) {
    tone(buzzerPin, buzzerFrequencyHz, beepDurationMs);
    fullRefresh();
  }
}
