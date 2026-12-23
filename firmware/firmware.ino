#include <ESPmDNS.h>
#include <Preferences.h>
#include <Seeed_GFX.h>
#include <WiFi.h>
#include <driver/rtc_io.h>
#include <esp_partition.h>
#include <esp_sleep.h>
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
constexpr uint8_t moveKeyPin = 5;
constexpr uint8_t gridKeyPin = 4;
constexpr uint8_t nextKeyPin = 3;
constexpr uint8_t buzzerPin = 45;
constexpr uint32_t buzzerFrequencyHz = 2700;
constexpr uint8_t buzzerDutyBits = 10;
constexpr uint8_t ringDutyPercent = 12;
constexpr uint8_t loudestDutyPercent = 50;
constexpr uint32_t beepMs = 200;
constexpr uint32_t beepPeriodMs = 400;
constexpr uint32_t ringDurationMs = 30000;
constexpr uint32_t debounceMs = 40;
constexpr uint32_t longMoveMs = 800;
constexpr uint16_t panelWidth = 800;
constexpr uint16_t panelHeight = 480;
constexpr size_t rowBytes = panelWidth / 8;
constexpr size_t frameBytes = rowBytes * panelHeight;
constexpr size_t bodyCapacityBytes = 64 * 1024;
constexpr uint16_t glyphStripHeight = 24;
constexpr size_t glyphStripBytes = rowBytes * glyphStripHeight;
constexpr uint8_t glyphCount = 20;
constexpr uint8_t colonGlyph = 10;
constexpr uint8_t asOfGlyph = 11;
constexpr uint8_t mondayGlyph = 12;
constexpr uint8_t unitGlyph = 19;
constexpr uint8_t timerCapacity = 8;
constexpr uint8_t moveStopCapacity = 16;
constexpr uint16_t stampPaddingPixels = 4;
constexpr uint16_t stampGapPixels = 6;
constexpr uint32_t stampAfterUnansweredUs = 3000000;
constexpr uint32_t pressRetryDelayMs = 2000;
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
constexpr uint32_t longestSleepSeconds = 3600;
constexpr uint32_t betweenSessionsAwakeSeconds = 30;
constexpr uint32_t awakeWithoutHeaderSeconds = 600;
constexpr uint32_t unansweredAwakeMs = 60000;
constexpr uint32_t afterRingAwakeMs = 300000;
constexpr int32_t wakeBeforeTimerSeconds = 120;

namespace PanelCommand {
constexpr uint8_t panelSetting = 0x00;
constexpr uint8_t powerSetting = 0x01;
constexpr uint8_t powerOff = 0x02;
constexpr uint8_t powerOn = 0x04;
constexpr uint8_t boosterSoftStart = 0x06;
constexpr uint8_t deepSleep = 0x07;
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
constexpr uint8_t forceTemperature = 0xE5;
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
constexpr char glyphStrip[] = "glyph_strip";
}

struct Rectangle {
  uint16_t x = 0;
  uint16_t y = 0;
  uint16_t width = 0;
  uint16_t height = 0;
};

enum class Key : uint8_t { move, grid, next, undo };

struct KeyInput {
  uint8_t pin = 0;
  const char* name = "";
  bool down = false;
  uint32_t changeMs = 0;
};

struct Timer {
  Rectangle slot;
  time_t endsAtUnixSeconds = 0;
  int32_t shownMinutes = -1;
  bool hasRung = false;
};

struct GlyphStrip {
  char name[24] = "";
  Rectangle glyphs[glyphCount];
  uint8_t bits[glyphStripBytes] = {};
};

struct Request {
  char wakeReason[8] = "";
  char body[96] = "";
  uint32_t startUs = 0;
  uint32_t sequence = 0;
  time_t timerEndsAtUnixSeconds = 0;
  bool waitsForWifi = false;
  bool sent = false;
};

struct Reply {
  bool answered = false;
  bool sent = false;
  int status = 0;
  size_t bodyLength = 0;
  char frameId[24] = "";
  char refreshKind[12] = "";
  char date[40] = "";
  char glyphStripName[24] = "";
  Rectangle glyphs[glyphCount];
  uint8_t glyphsRead = 0;
  Timer timers[timerCapacity];
  uint8_t timerCount = 0;
  Rectangle moveStops[moveStopCapacity];
  uint8_t moveStopCount = 0;
  uint32_t nextStartsTimerSeconds = 0;
  int16_t utcOffsetMinutes = 0;
  uint32_t nextWakeSeconds = longestSleepSeconds;
  uint32_t stayAwakeSeconds = awakeWithoutHeaderSeconds;
  float requestOutMs = 0;
  float firstByteMs = 0;
  float lastByteMs = 0;
  float decodedMs = 0;
};

enum class WifiState : uint8_t { unconfigured, waiting, connecting, up };

uint8_t* frame = nullptr;
uint8_t* shownFrame = nullptr;
uint8_t* incomingFrame = nullptr;
uint8_t* bodyBuffer = nullptr;
uint8_t* compressedBuffer = nullptr;
uint8_t* inflateBuffer = nullptr;
RTC_DATA_ATTR char shownFrameId[24] = "";
bool frameUnanswered = false;
bool controllerHoldsShownFrame = false;
uint32_t fullShownUs = 0;
bool panelPowered = false;
RTC_DATA_ATTR Timer timers[timerCapacity];
RTC_DATA_ATTR uint8_t timerCount = 0;
RTC_DATA_ATTR Rectangle moveStops[moveStopCapacity];
RTC_DATA_ATTR uint8_t moveStopCount = 0;
RTC_DATA_ATTR int8_t highlightedStop = -1;
RTC_DATA_ATTR uint32_t shownNextStartsTimerSeconds = 0;
RTC_DATA_ATTR time_t shownFrameUnixSeconds = 0;
RTC_DATA_ATTR int16_t shownUtcOffsetMinutes = 0;
RTC_DATA_ATTR bool stampShown = false;
RTC_DATA_ATTR time_t nextWakeUnixSeconds = 0;
RTC_DATA_ATTR uint32_t stayAwakeSeconds = betweenSessionsAwakeSeconds;
RTC_DATA_ATTR bool frameSaved = false;
bool wokeOnSchedule = false;
time_t awaitedTimerEndsAtUnixSeconds = 0;
uint32_t lastActivityMs = 0;
bool currentFrameDue = false;
RTC_DATA_ATTR bool pressAwaitsRetry = false;
uint32_t pressRetryAtMs = 0;
bool ringing = false;
bool beepSounding = false;
uint32_t ringStartMs = 0;
bool ringDone = false;
uint32_t ringDoneMs = 0;
uint32_t ringDuty = 0;
GlyphStrip glyphStrip;
GlyphStrip fetchedGlyphStrip;
std::atomic<bool> glyphStripFetched{false};
KeyInput keyInputs[] = {{moveKeyPin, "move"}, {gridKeyPin, "grid"}, {nextKeyPin, "next"}};
bool moveQueued = false;
uint32_t moveEdgeUs = 0;
bool moveGestureSpent = false;
RTC_DATA_ATTR bool undoQueued = false;
uint32_t undoEdgeUs = 0;
bool pressQueued = false;
Key queuedKey = Key::next;
uint32_t queuedEdgeUs = 0;
char lineBuffer[256];
size_t lineLength = 0;
QueueHandle_t requests = nullptr;
QueueHandle_t replies = nullptr;
RTC_DATA_ATTR Request pendingRequest;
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

void powerOnPanel() {
  panelCommand(PanelCommand::powerOn);
  panelPowered = true;
}

void powerOffPanel() {
  panelCommand(PanelCommand::powerOff);
  delay(1);
  waitReady();
  panelPowered = false;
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

// PROTOTYPE (#141): the register waveform of Seeed_GFX2's Driver_UC8179::initFast.
void configureSeeedFastRefresh() {
  panelCommand(PanelCommand::panelSetting, {0x3F});
  panelCommand(PanelCommand::powerSetting, {0x07, 0x17, 0x3F, 0x3F, 0x09});
  panelCommand(PanelCommand::boosterSoftStart, {0x17, 0x17, 0x28, 0x17});
  panelCommand(PanelCommand::frameRate, {0x06});
  panelCommand(PanelCommand::vcomDc, {0x16});
  panelCommand(PanelCommand::resolution,
               {panelWidth >> 8, panelWidth & 0xFF, panelHeight >> 8, panelHeight & 0xFF});
  const uint8_t vcomLut[42] = {0x26, 0x0F, 0x18, 0x18, 0x14, 0x01, 0x00, 0x0A, 0x00, 0x00, 0x00, 0x01};
  const uint8_t toWhiteLut[42] = {0x55, 0x06, 0x0C, 0x17, 0x02, 0x01, 0x2A,
                                  0x02, 0x1C, 0x02, 0x0D, 0x01, 0x80, 0x02};
  const uint8_t toBlackLut[42] = {0xAA, 0x06, 0x0C, 0x17, 0x02, 0x01, 0x15,
                                  0x02, 0x1C, 0x02, 0x0D, 0x01, 0x40, 0x02};
  const uint8_t* const lutsByTable[] = {vcomLut, toWhiteLut, toWhiteLut, toBlackLut, toBlackLut};
  for (uint8_t table = 0; table < std::size(lutsByTable); table++) {
    panelCommand(PanelCommand::firstLut + table);
    sendToPanel(true, lutsByTable[table], sizeof vcomLut);
  }
}

// PROTOTYPE (#141): refreshKind picks the waveform: "seeed-fast", "otp-<celsius>", else the sensor's.
void fullRefresh(const char* refreshKind) {
  hardwareReset();
  unsigned forcedCelsius = 0;
  if (strcmp(refreshKind, "seeed-fast") == 0) {
    configureSeeedFastRefresh();
  } else {
    panelCommand(PanelCommand::panelSetting, {0x1F});
    if (sscanf(refreshKind, "otp-%u", &forcedCelsius) == 1) {
      panelCommand(PanelCommand::cascade, {0x02});
      panelCommand(PanelCommand::forceTemperature, {static_cast<uint8_t>(forcedCelsius)});
    } else {
      panelCommand(PanelCommand::cascade, {0x00});
    }
  }
  powerOnPanel();
  delay(1);
  waitReady();
  transferToPanel(shownFrame, frame);
  const uint32_t refreshStartUs = micros();
  refreshPanel();
  fullShownUs = micros();
  Serial.printf("full_refresh kind=%s refresh_ms=%.1f\n", refreshKind,
                (fullShownUs - refreshStartUs) / 1000.0f);
  powerOffPanel();
  memcpy(shownFrame, frame, frameBytes);
  configurePartialRefresh();
}

uint32_t refreshPartially() {
  powerOnPanel();
  waitReady();
  transferToPanel(controllerHoldsShownFrame ? nullptr : shownFrame, frame);
  refreshPanel();
  const uint32_t firstPassShownUs = micros();
  transferToPanel(shownFrame, frame);
  refreshPanel();
  memcpy(shownFrame, frame, frameBytes);
  controllerHoldsShownFrame = true;
  powerOffPanel();
  return firstPassShownUs;
}

void paintPixel(uint16_t x, uint16_t y, bool black) {
  if (x >= panelWidth || y >= panelHeight) return;
  uint8_t& cell = frame[y * rowBytes + x / 8];
  const uint8_t mask = 0x80 >> (x % 8);
  cell = black ? cell & ~mask : cell | mask;
}

void fillRectangle(const Rectangle& area, bool black) {
  for (uint16_t row = 0; row < area.height; row++) {
    for (uint16_t column = 0; column < area.width; column++) {
      paintPixel(area.x + column, area.y + row, black);
    }
  }
}

void invertRectangle(const Rectangle& area) {
  for (uint16_t row = 0; row < area.height; row++) {
    for (uint16_t column = 0; column < area.width; column++) {
      const uint16_t x = area.x + column;
      frame[(area.y + row) * rowBytes + x / 8] ^= 0x80 >> (x % 8);
    }
  }
}

void drawGlyph(uint8_t glyphIndex, uint16_t left, uint16_t top, bool inverted) {
  const Rectangle& glyph = glyphStrip.glyphs[glyphIndex];
  for (uint16_t row = 0; row < glyph.height; row++) {
    for (uint16_t column = 0; column < glyph.width; column++) {
      const uint16_t stripX = glyph.x + column;
      const uint8_t cell = glyphStrip.bits[(glyph.y + row) * rowBytes + stripX / 8];
      const bool black = !(cell & (0x80 >> (stripX % 8)));
      paintPixel(left + column, top + row, black != inverted);
    }
  }
}

struct tm serverLocalTime(time_t unixSeconds) {
  const time_t localSeconds = unixSeconds + shownUtcOffsetMinutes * 60;
  struct tm calendar;
  gmtime_r(&localSeconds, &calendar);
  return calendar;
}

void drawReading(const Timer& timer, const uint8_t* reading, size_t glyphTotal) {
  fillRectangle(timer.slot, timer.hasRung);
  uint16_t left = timer.slot.x + timer.slot.width;
  for (size_t readingIndex = glyphTotal; readingIndex-- > 0;) {
    left -= glyphStrip.glyphs[reading[readingIndex]].width;
    drawGlyph(reading[readingIndex], left, timer.slot.y, timer.hasRung);
  }
}

void drawMinutes(const Timer& timer, int32_t minutes) {
  char digits[12];
  const int digitCount = snprintf(digits, sizeof digits, "%ld", (long)minutes);
  uint8_t reading[sizeof digits + 1];
  for (int digitIndex = 0; digitIndex < digitCount; digitIndex++) {
    reading[digitIndex] = digits[digitIndex] - '0';
  }
  reading[digitCount] = unitGlyph;
  drawReading(timer, reading, digitCount + 1);
}

void startRing(uint8_t dutyPercent) {
  ringing = true;
  ringStartMs = millis();
  ringDuty = ((1 << buzzerDutyBits) - 1) * min(dutyPercent, loudestDutyPercent) / 100;
}

void stopRing() {
  if (!ringing) return;
  ringing = beepSounding = false;
  ringDone = true;
  ringDoneMs = millis();
  ledcWrite(buzzerPin, 0);
  Serial.println("ring_done");
}

void ringEndedTimers(time_t now) {
  for (uint8_t timerIndex = 0; timerIndex < timerCount; timerIndex++) {
    Timer& timer = timers[timerIndex];
    if (timer.hasRung || timer.endsAtUnixSeconds > now) continue;
    timer.hasRung = true;
    timer.shownMinutes = -1;
    startRing(ringDutyPercent);
    currentFrameDue = true;
    Serial.printf("timer_rung ends_unix_s=%ld\n", (long)timer.endsAtUnixSeconds);
  }
}

bool drawTimers(time_t now) {
  if (!glyphStrip.name[0]) return false;
  bool drawn = false;
  for (uint8_t timerIndex = 0; timerIndex < timerCount; timerIndex++) {
    Timer& timer = timers[timerIndex];
    const int32_t minutes =
        timer.endsAtUnixSeconds > now ? (timer.endsAtUnixSeconds - now + 59) / 60 : 0;
    if (timer.slot.width == 0 || minutes == timer.shownMinutes) continue;
    drawMinutes(timer, minutes);
    timer.shownMinutes = minutes;
    drawn = true;
    Serial.printf("timer_shown minutes=%ld ends_unix_s=%ld\n", (long)minutes,
                  (long)timer.endsAtUnixSeconds);
  }
  return drawn;
}

bool drawEndTimes() {
  if (!glyphStrip.name[0]) return false;
  bool drawn = false;
  for (uint8_t timerIndex = 0; timerIndex < timerCount; timerIndex++) {
    Timer& timer = timers[timerIndex];
    if (timer.slot.width == 0 || timer.hasRung) continue;
    const struct tm calendar = serverLocalTime(timer.endsAtUnixSeconds);
    const uint8_t reading[] = {static_cast<uint8_t>(calendar.tm_hour / 10),
                               static_cast<uint8_t>(calendar.tm_hour % 10), colonGlyph,
                               static_cast<uint8_t>(calendar.tm_min / 10),
                               static_cast<uint8_t>(calendar.tm_min % 10)};
    drawReading(timer, reading, std::size(reading));
    timer.shownMinutes = -1;
    drawn = true;
    Serial.printf("timer_shown ends_at=%02d:%02d ends_unix_s=%ld\n", calendar.tm_hour,
                  calendar.tm_min, (long)timer.endsAtUnixSeconds);
  }
  return drawn;
}

void showStamp() {
  if (stampShown || shownFrameUnixSeconds == 0 || !glyphStrip.name[0]) return;
  const struct tm calendar = serverLocalTime(shownFrameUnixSeconds);
  const uint8_t stampGlyphs[] = {asOfGlyph,
                                 static_cast<uint8_t>(mondayGlyph + (calendar.tm_wday + 6) % 7),
                                 static_cast<uint8_t>(calendar.tm_hour / 10),
                                 static_cast<uint8_t>(calendar.tm_hour % 10),
                                 colonGlyph,
                                 static_cast<uint8_t>(calendar.tm_min / 10),
                                 static_cast<uint8_t>(calendar.tm_min % 10)};
  const auto advance = [](uint8_t glyphIndex) {
    return glyphStrip.glyphs[glyphIndex].width + (glyphIndex >= asOfGlyph ? stampGapPixels : 0);
  };
  Rectangle box;
  box.width = 2 * stampPaddingPixels;
  for (const uint8_t glyphIndex : stampGlyphs) box.width += advance(glyphIndex);
  box.height = glyphStripHeight + 2 * stampPaddingPixels;
  box.x = panelWidth - box.width;
  box.y = panelHeight - box.height;
  fillRectangle(box, false);
  uint16_t left = box.x + stampPaddingPixels;
  for (const uint8_t glyphIndex : stampGlyphs) {
    drawGlyph(glyphIndex, left, box.y + stampPaddingPixels, false);
    left += advance(glyphIndex);
  }
  stampShown = true;
  refreshPartially();
  char stampText[12];
  strftime(stampText, sizeof stampText, "%a %H:%M", &calendar);
  Serial.printf("stamp as_of=\"%s\"\n", stampText);
}

void soundBuzzer() {
  if (!ringing) return;
  const uint32_t ringMs = millis() - ringStartMs;
  if (ringMs >= ringDurationMs) {
    stopRing();
    return;
  }
  const bool beepDue = ringMs % beepPeriodMs < beepMs;
  if (beepDue == beepSounding) return;
  beepSounding = beepDue;
  ledcWrite(buzzerPin, beepDue ? ringDuty : 0);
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

bool decodePng(const uint8_t* png, size_t length, uint8_t* target, uint16_t width,
               uint16_t height) {
  const size_t lineBytes = width / 8;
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
      headerMatches = readBigEndian(data) == width && readBigEndian(data + 4) == height &&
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
  const size_t inflatedLength = (lineBytes + 1) * height;
  if (tinfl_decompress_mem_to_mem(inflateBuffer, inflatedLength, compressedBuffer,
                                  compressedLength, TINFL_FLAG_PARSE_ZLIB_HEADER) !=
      inflatedLength) {
    return false;
  }
  for (uint16_t row = 0; row < height; row++) {
    const uint8_t filter = inflateBuffer[row * (lineBytes + 1)];
    const uint8_t* input = inflateBuffer + row * (lineBytes + 1) + 1;
    uint8_t* line = target + row * lineBytes;
    const uint8_t* lineAbove = row > 0 ? line - lineBytes : nullptr;
    for (size_t column = 0; column < lineBytes; column++) {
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

bool fitsWithin(const Rectangle& area, uint16_t width, uint16_t height) {
  return area.x + area.width <= width && area.y + area.height <= height;
}

void readTimerSlots(const char* text, Reply& reply) {
  Timer timer;
  unsigned long endsAtUnixSeconds = 0;
  int consumedCharacters = 0;
  while (reply.timerCount < timerCapacity &&
         sscanf(text, "%hu,%hu,%hu,%hu,%lu %n", &timer.slot.x, &timer.slot.y, &timer.slot.width,
                &timer.slot.height, &endsAtUnixSeconds, &consumedCharacters) == 5) {
    timer.endsAtUnixSeconds = endsAtUnixSeconds;
    if (fitsWithin(timer.slot, panelWidth, panelHeight)) reply.timers[reply.timerCount++] = timer;
    text += consumedCharacters;
  }
}

uint8_t readRectangles(const char* text, Rectangle* rectangles, uint8_t capacity,
                       uint16_t withinHeight) {
  uint8_t count = 0;
  Rectangle rectangle;
  int consumedCharacters = 0;
  while (count < capacity &&
         sscanf(text, "%hu,%hu,%hu,%hu %n", &rectangle.x, &rectangle.y, &rectangle.width,
                &rectangle.height, &consumedCharacters) == 4 &&
         fitsWithin(rectangle, panelWidth, withinHeight)) {
    rectangles[count++] = rectangle;
    text += consumedCharacters;
  }
  return count;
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

bool requestFromServer(const char* method, const char* path, const Request& request,
                       Reply& reply) {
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
      "%s %s HTTP/1.1\r\nHost: %s\r\nConnection: close\r\nContent-Length: %u\r\n"
      "Authorization: Bearer %s\r\nBattery-Millivolts: %lu\r\nRSSI: %d\r\n"
      "Firmware-Version: %s\r\nWake-Reason: %s\r\n\r\n%s",
      method, path, serverName.c_str(), (unsigned)strlen(request.body), token.c_str(),
      (unsigned long)millivolts, rssi, firmwareVersion, request.wakeReason, request.body);
  reply.sent = true;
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
  char numberText[12] = "";
  char listText[320] = "";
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
    readHeader(line, "Glyph-Strip", reply.glyphStripName, sizeof reply.glyphStripName);
    if (readHeader(line, "Next-Starts-Timer-Seconds", numberText, sizeof numberText)) {
      reply.nextStartsTimerSeconds = strtoul(numberText, nullptr, 10);
    }
    if (readHeader(line, "Utc-Offset-Minutes", numberText, sizeof numberText)) {
      reply.utcOffsetMinutes = atoi(numberText);
    }
    if (readHeader(line, "Next-Wake-Seconds", numberText, sizeof numberText)) {
      reply.nextWakeSeconds = strtoul(numberText, nullptr, 10);
    }
    if (readHeader(line, "Stay-Awake-Seconds", numberText, sizeof numberText)) {
      reply.stayAwakeSeconds = strtoul(numberText, nullptr, 10);
    }
    if (readHeader(line, "Timer-Slots", listText, sizeof listText)) readTimerSlots(listText, reply);
    if (readHeader(line, "Glyphs", listText, sizeof listText)) {
      reply.glyphsRead = readRectangles(listText, reply.glyphs, glyphCount, glyphStripHeight);
    }
    if (readHeader(line, "Move-Stops", listText, sizeof listText)) {
      reply.moveStopCount =
          readRectangles(listText, reply.moveStops, moveStopCapacity, panelHeight);
    }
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
  if (!requestFromServer("POST", "/terminal", request, reply)) return false;
  setClock(reply.date);
  const bool decoded =
      decodePng(bodyBuffer, reply.bodyLength, incomingFrame, panelWidth, panelHeight);
  reply.decodedMs = msSince(request.startUs);
  if (decoded) return true;
  Serial.println("decode_failed");
  return false;
}

void fetchGlyphStrip(const char* name) {
  Request request;
  strlcpy(request.wakeReason, "strip", sizeof request.wakeReason);
  request.startUs = micros();
  char path[64];
  snprintf(path, sizeof path, "/terminal/glyph-strip/%s", name);
  Reply reply;
  if (!requestFromServer("GET", path, request, reply) || reply.glyphsRead != glyphCount ||
      !decodePng(bodyBuffer, reply.bodyLength, fetchedGlyphStrip.bits, panelWidth,
                 glyphStripHeight)) {
    Serial.printf("glyph_strip_failed name=%s\n", name);
    return;
  }
  memcpy(fetchedGlyphStrip.glyphs, reply.glyphs, sizeof reply.glyphs);
  strlcpy(fetchedGlyphStrip.name, name, sizeof fetchedGlyphStrip.name);
  preferences.putBytes(SettingKey::glyphStrip, &fetchedGlyphStrip, sizeof fetchedGlyphStrip);
  glyphStripFetched = true;
  Serial.printf("glyph_strip name=%s source=server\n", name);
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
  while (true) {
    keepWifiUp();
    if (xQueuePeek(requests, &request, pdMS_TO_TICKS(networkPollMs)) != pdTRUE) continue;
    const bool wifiPending =
        wifiState == WifiState::waiting || wifiState == WifiState::connecting;
    if (request.waitsForWifi && wifiPending) {
      delay(networkPollMs);
      continue;
    }
    if (xQueueReceive(requests, &request, 0) != pdTRUE) continue;
    Reply reply;
    reply.answered = fetchFrame(request, reply);
    xQueueSend(replies, &reply, portMAX_DELAY);
    if (reply.answered && reply.glyphStripName[0] && !glyphStripFetched &&
        strcmp(reply.glyphStripName, fetchedGlyphStrip.name) != 0) {
      fetchGlyphStrip(reply.glyphStripName);
    }
  }
}

void requestCurrentFrame(const char* wakeReason, bool waitsForWifi) {
  frameUnanswered = true;
  pendingRequest = Request();
  strlcpy(pendingRequest.wakeReason, wakeReason, sizeof pendingRequest.wakeReason);
  pendingRequest.startUs = micros();
  pendingRequest.waitsForWifi = waitsForWifi;
  xQueueSend(requests, &pendingRequest, 0);
}

void adoptReply(const Reply& reply) {
  memcpy(frame, incomingFrame, frameBytes);
  Timer adopted[timerCapacity];
  currentFrameDue = false;
  for (uint8_t slotIndex = 0; slotIndex < reply.timerCount; slotIndex++) {
    Timer& timer = adopted[slotIndex];
    timer = reply.timers[slotIndex];
    for (uint8_t heldIndex = 0; heldIndex < timerCount; heldIndex++) {
      const Timer& heldTimer = timers[heldIndex];
      if (heldTimer.endsAtUnixSeconds == timer.endsAtUnixSeconds) timer.hasRung = heldTimer.hasRung;
    }
    if (timer.hasRung) currentFrameDue = true;
  }
  memcpy(timers, adopted, sizeof timers);
  timerCount = reply.timerCount;
  memcpy(moveStops, reply.moveStops, sizeof moveStops);
  moveStopCount = reply.moveStopCount;
  highlightedStop = -1;
  moveQueued = false;
  shownNextStartsTimerSeconds = reply.nextStartsTimerSeconds;
  shownFrameUnixSeconds = time(nullptr);
  shownUtcOffsetMinutes = reply.utcOffsetMinutes;
  nextWakeUnixSeconds = shownFrameUnixSeconds + reply.nextWakeSeconds;
  stayAwakeSeconds = reply.stayAwakeSeconds;
  stampShown = false;
  ringEndedTimers(shownFrameUnixSeconds);
  drawTimers(shownFrameUnixSeconds);
}

void requestScheduledFrame(time_t now) {
  if (nextWakeUnixSeconds <= now) nextWakeUnixSeconds = now + longestSleepSeconds;
  requestCurrentFrame("refresh", wifiConnections == 0);
}

bool asksPartialRefresh(const Reply& reply) {
  return shownFrameId[0] && strcmp(reply.refreshKind, "partial") == 0;
}

void showCurrentFrame(const Reply& reply) {
  const bool booting = strcmp(pendingRequest.wakeReason, "boot") == 0;
  if (reply.answered) {
    adoptReply(reply);
    const bool unchanged = memcmp(frame, shownFrame, frameBytes) == 0;
    if (!unchanged && asksPartialRefresh(reply)) refreshPartially();
    else if (!unchanged) fullRefresh(reply.refreshKind);
    strlcpy(shownFrameId, reply.frameId, sizeof shownFrameId);
    Serial.printf("%s frame_id=%s visible_ms=%.1f\n", unchanged ? "unchanged" : "shown",
                  shownFrameId, msSince(pendingRequest.startUs));
  } else if (!booting) {
    Serial.printf("refresh_failed wake_reason=%s\n", pendingRequest.wakeReason);
    showStamp();
  }
  frameUnanswered = false;
  if (booting) Serial.printf("ready firmware=%s\n", firmwareVersion);
}

void moveHighlight(uint32_t keyEdgeUs) {
  if (moveStopCount == 0) {
    Serial.println("press_ignored key=move reason=stops");
    return;
  }
  if (highlightedStop >= 0) invertRectangle(moveStops[highlightedStop]);
  highlightedStop = highlightedStop + 1 < moveStopCount ? highlightedStop + 1 : -1;
  if (highlightedStop >= 0) invertRectangle(moveStops[highlightedStop]);
  const uint32_t firstPassShownUs = refreshPartially();
  Serial.printf("move stop=%d stops=%u visible_ms=%.1f second_pass_ms=%.1f\n", highlightedStop,
                moveStopCount, (firstPassShownUs - keyEdgeUs) / 1000.0f, msSince(keyEdgeUs));
}

const char* keyName(Key key) {
  return key == Key::undo ? "undo" : keyInputs[static_cast<uint8_t>(key)].name;
}

void sendPress(Key key, uint32_t keyEdgeUs) {
  frameUnanswered = true;
  const bool waitsForWifi = wifiConnections == 0;
  if (!waitsForWifi) powerOnPanel();
  const time_t pressedAtUnixSeconds = time(nullptr);
  pendingRequest = Request();
  if (key == Key::next && highlightedStop < 0 && shownNextStartsTimerSeconds > 0 &&
      timerCount < timerCapacity) {
    timers[timerCount] = Timer();
    timers[timerCount].endsAtUnixSeconds = pressedAtUnixSeconds + shownNextStartsTimerSeconds;
    pendingRequest.timerEndsAtUnixSeconds = timers[timerCount].endsAtUnixSeconds;
    Serial.printf("timer_started seconds=%lu ends_unix_s=%ld\n",
                  (unsigned long)shownNextStartsTimerSeconds,
                  (long)timers[timerCount].endsAtUnixSeconds);
    timerCount++;
  }
  pendingRequest.sequence = preferences.getUInt(SettingKey::sequence, 0) + 1;
  preferences.putUInt(SettingKey::sequence, pendingRequest.sequence);
  strlcpy(pendingRequest.wakeReason, "key", sizeof pendingRequest.wakeReason);
  char stopText[4] = "";
  if (highlightedStop >= 0) snprintf(stopText, sizeof stopText, "%d", highlightedStop);
  snprintf(pendingRequest.body, sizeof pendingRequest.body,
           "sequence=%lu frame=%s key=%s stop=%s unix-seconds=%ld\n",
           (unsigned long)pendingRequest.sequence, shownFrameId, keyName(key), stopText,
           (long)pressedAtUnixSeconds);
  pendingRequest.startUs = keyEdgeUs;
  pendingRequest.waitsForWifi = waitsForWifi;
  xQueueSend(requests, &pendingRequest, 0);
}

void showPress(const Reply& reply) {
  const uint32_t keyEdgeUs = pendingRequest.startUs;
  if (!reply.answered) {
    if (panelPowered) {
      waitReady();
      powerOffPanel();
    }
    pressAwaitsRetry = true;
    pressRetryAtMs = millis() + pressRetryDelayMs;
    if (reply.sent) pendingRequest.sent = true;
    Serial.printf("press_failed sequence=%lu status=%d\n", (unsigned long)pendingRequest.sequence,
                  reply.status);
    return;
  }
  if (!panelPowered) powerOnPanel();
  const bool partial = asksPartialRefresh(reply);
  adoptReply(reply);
  waitReady();
  const float powerReadyMs = msSince(keyEdgeUs);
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
  if (!partial) {
    fullRefresh(reply.refreshKind);
    visibleMs = (fullShownUs - keyEdgeUs) / 1000.0f;
    strlcpy(shownFrameId, reply.frameId, sizeof shownFrameId);
  }
  frameUnanswered = false;
  Serial.printf(
      "press sequence=%lu frame_id=%s refresh=%s bytes=%u request_out_ms=%.1f "
      "first_byte_ms=%.1f last_byte_ms=%.1f decoded_ms=%.1f power_ready_ms=%.1f "
      "transferred_ms=%.1f visible_ms=%.1f second_pass_ms=%.1f timers=%u\n",
      (unsigned long)pendingRequest.sequence, shownFrameId, reply.refreshKind,
      (unsigned)reply.bodyLength, reply.requestOutMs, reply.firstByteMs, reply.lastByteMs,
      reply.decodedMs, powerReadyMs, transferredMs, visibleMs, secondPassMs, timerCount);
}

void dropTimer(time_t endsAtUnixSeconds) {
  for (int timerIndex = timerCount - 1; timerIndex >= 0; timerIndex--) {
    if (timers[timerIndex].endsAtUnixSeconds != endsAtUnixSeconds) continue;
    memmove(&timers[timerIndex], &timers[timerIndex + 1],
            (timerCount - timerIndex - 1) * sizeof(Timer));
    timerCount--;
    Serial.printf("timer_dropped ends_unix_s=%ld\n", (long)endsAtUnixSeconds);
    return;
  }
}

bool undoLastPress(uint32_t keyEdgeUs) {
  if (frameUnanswered && pendingRequest.sequence != 0) {
    Request withdrawn;
    if (pendingRequest.sent ||
        (!pressAwaitsRetry && xQueueReceive(requests, &withdrawn, 0) != pdTRUE)) {
      return false;
    }
    if (panelPowered) {
      waitReady();
      powerOffPanel();
    }
    pressAwaitsRetry = frameUnanswered = false;
    Serial.printf("press_dropped sequence=%lu\n", (unsigned long)pendingRequest.sequence);
    if (pendingRequest.timerEndsAtUnixSeconds) dropTimer(pendingRequest.timerEndsAtUnixSeconds);
    return true;
  }
  if (frameUnanswered) return false;
  sendPress(Key::undo, keyEdgeUs);
  return true;
}

void noteActivity() {
  lastActivityMs = millis();
  wokeOnSchedule = false;
}

void handleKeyEdge(Key key) {
  noteActivity();
  const bool wasRinging = ringing;
  stopRing();
  const bool worksWhileUnanswered = key == Key::move || key == Key::undo;
  const char* ignoredReason = nullptr;
  if (!frame) ignoredReason = "panel";
  else if (worksWhileUnanswered && wasRinging) ignoredReason = "ring";
  else if (key == Key::undo && (undoQueued || !shownFrameId[0])) ignoredReason = "unanswered";
  else if (!worksWhileUnanswered && (frameUnanswered || pressQueued || undoQueued)) {
    ignoredReason = "unanswered";
  }
  if (ignoredReason) {
    Serial.printf("press_ignored key=%s reason=%s\n", keyName(key), ignoredReason);
  } else if (key == Key::move) {
    moveQueued = true;
    moveEdgeUs = micros();
  } else if (key == Key::undo) {
    undoQueued = true;
    undoEdgeUs = micros();
  } else {
    pressQueued = true;
    queuedKey = key;
    queuedEdgeUs = micros();
  }
}

void handleLine(char* line, bool pressesOnly) {
  noteActivity();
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
    for (uint8_t keyIndex = 0; keyIndex < std::size(keyInputs); keyIndex++) {
      if (strcmp(argument, keyInputs[keyIndex].name) == 0) {
        handleKeyEdge(static_cast<Key>(keyIndex));
        return;
      }
    }
    if (strcmp(argument, "long-move") == 0) handleKeyEdge(Key::undo);
    else Serial.println("press_usage press move|grid|next|long-move");
  } else if (strcmp(command, "ring") == 0) {
    const uint8_t dutyPercent = *argument ? atoi(argument) : ringDutyPercent;
    stopRing();
    if (dutyPercent > 0) startRing(dutyPercent);
    Serial.printf("ring duty_percent=%u\n", dutyPercent);
  } else if (strcmp(command, "frame") == 0) {
    const bool saved = strcmp(argument, "saved") == 0;
    const esp_partition_t* partition = framePartition();
    if (saved && (!frameSaved || !partition)) {
      Serial.println("frame_failed reason=unsaved");
      return;
    }
    Serial.printf("frame rows=%u row_bytes=%u\n", panelHeight, (unsigned)rowBytes);
    char rowText[rowBytes * 2 + 2];
    uint8_t rowBits[rowBytes];
    for (uint16_t row = 0; row < panelHeight; row++) {
      if (!saved) {
        memcpy(rowBits, shownFrame + row * rowBytes, rowBytes);
      } else if (esp_partition_read(partition, row * rowBytes, rowBits, rowBytes) != ESP_OK) {
        Serial.printf("frame_failed reason=read row=%u\n", row);
        return;
      }
      for (size_t column = 0; column < rowBytes; column++) {
        snprintf(rowText + column * 2, 3, "%02x", rowBits[column]);
      }
      rowText[rowBytes * 2] = '\n';
      Serial.write(rowText, rowBytes * 2 + 1);
    }
    Serial.println("frame_done");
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
  soundBuzzer();
  const uint32_t nowMs = millis();
  for (uint8_t keyIndex = 0; keyIndex < std::size(keyInputs); keyIndex++) {
    KeyInput& keyInput = keyInputs[keyIndex];
    const Key key = static_cast<Key>(keyIndex);
    const bool down = digitalRead(keyInput.pin) == LOW;
    if (down == keyInput.down || nowMs - keyInput.changeMs < debounceMs) continue;
    keyInput.down = down;
    keyInput.changeMs = nowMs;
    if (key != Key::move) {
      if (down) handleKeyEdge(key);
    } else if (down) {
      noteActivity();
      moveGestureSpent = ringing;
      if (ringing) handleKeyEdge(key);
    } else if (!moveGestureSpent) {
      handleKeyEdge(key);
    }
  }
  const KeyInput& moveKey = keyInputs[static_cast<uint8_t>(Key::move)];
  if (moveKey.down && !moveGestureSpent && nowMs - moveKey.changeMs >= longMoveMs) {
    moveGestureSpent = true;
    handleKeyEdge(Key::undo);
  }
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

const esp_partition_t* framePartition() {
  return esp_partition_find_first(ESP_PARTITION_TYPE_DATA, ESP_PARTITION_SUBTYPE_DATA_SPIFFS,
                                  nullptr);
}

bool saveShownFrame() {
  const esp_partition_t* partition = framePartition();
  if (!partition) return false;
  if (frameSaved && esp_partition_read(partition, 0, frame, frameBytes) == ESP_OK &&
      memcmp(frame, shownFrame, frameBytes) == 0) {
    return true;
  }
  const size_t eraseBytes =
      (frameBytes + partition->erase_size - 1) / partition->erase_size * partition->erase_size;
  return esp_partition_erase_range(partition, 0, eraseBytes) == ESP_OK &&
         esp_partition_write(partition, 0, shownFrame, frameBytes) == ESP_OK;
}

bool restoreShownFrame() {
  const esp_partition_t* partition = framePartition();
  if (!frameSaved || !partition ||
      esp_partition_read(partition, 0, shownFrame, frameBytes) != ESP_OK) {
    return false;
  }
  memcpy(frame, shownFrame, frameBytes);
  return true;
}

bool endsWithinWakeLead(const Timer& timer, time_t now) {
  const int32_t secondsLeft = timer.endsAtUnixSeconds - now;
  return secondsLeft > 0 && secondsLeft <= wakeBeforeTimerSeconds;
}

bool sleepDue(time_t now) {
  if (!frame || ringing || panelPowered || pressQueued || moveQueued) return false;
  if (ringDone && millis() - ringDoneMs < afterRingAwakeMs) return false;
  const uint32_t idleMs = millis() - lastActivityMs;
  if (frameUnanswered && idleMs < unansweredAwakeMs) return false;
  if (!wokeOnSchedule && idleMs < stayAwakeSeconds * 1000) return false;
  for (uint8_t timerIndex = 0; timerIndex < timerCount; timerIndex++) {
    const Timer& timer = timers[timerIndex];
    if (endsWithinWakeLead(timer, now)) return false;
    if (timer.endsAtUnixSeconds == awaitedTimerEndsAtUnixSeconds && timer.endsAtUnixSeconds > now) {
      return false;
    }
  }
  return true;
}

void sleepDeeply(time_t now) {
  if (frameUnanswered) showStamp();
  if (drawEndTimes()) refreshPartially();
  if (!sleepDue(now)) return;
  pressAwaitsRetry = frameUnanswered && pendingRequest.sequence != 0;
  uint32_t sleepSeconds = longestSleepSeconds;
  if (nextWakeUnixSeconds > now) {
    sleepSeconds = min<uint32_t>(sleepSeconds, nextWakeUnixSeconds - now);
  }
  for (uint8_t timerIndex = 0; timerIndex < timerCount; timerIndex++) {
    const time_t wakeUnixSeconds = timers[timerIndex].endsAtUnixSeconds - wakeBeforeTimerSeconds;
    if (wakeUnixSeconds > now) sleepSeconds = min<uint32_t>(sleepSeconds, wakeUnixSeconds - now);
  }
  frameSaved = saveShownFrame();
  panelCommand(PanelCommand::deepSleep, {0xA5});
  uint64_t wakeKeys = 0;
  for (const KeyInput& keyInput : keyInputs) {
    const gpio_num_t pin = static_cast<gpio_num_t>(keyInput.pin);
    rtc_gpio_init(pin);
    rtc_gpio_set_direction(pin, RTC_GPIO_MODE_INPUT_ONLY);
    rtc_gpio_pullup_en(pin);
    rtc_gpio_pulldown_dis(pin);
    wakeKeys |= 1ULL << keyInput.pin;
  }
  esp_sleep_enable_ext1_wakeup(wakeKeys, ESP_EXT1_WAKEUP_ANY_LOW);
  esp_sleep_enable_timer_wakeup(sleepSeconds * 1000000ULL);
  Serial.printf("deep_sleep seconds=%lu frame_saved=%d unix=%ld\n", (unsigned long)sleepSeconds,
                frameSaved, (long)now);
  Serial.flush();
  esp_deep_sleep_start();
}

void setup() {
  Serial.setTxBufferSize(serialTransmitBufferBytes);
  Serial.begin(115200);
  const esp_sleep_wakeup_cause_t wakeCause = esp_sleep_get_wakeup_cause();
  const uint64_t wakeKeys = esp_sleep_get_ext1_wakeup_status();
  requests = xQueueCreate(1, sizeof(Request));
  replies = xQueueCreate(1, sizeof(Reply));
  pinMode(batteryEnablePin, OUTPUT);
  for (const KeyInput& keyInput : keyInputs) {
    rtc_gpio_deinit(static_cast<gpio_num_t>(keyInput.pin));
    pinMode(keyInput.pin, INPUT_PULLUP);
  }
  ledcAttach(buzzerPin, buzzerFrequencyHz, buzzerDutyBits);
  ledcWrite(buzzerPin, 0);
  preferences.begin("evey");
  shownFrame = static_cast<uint8_t*>(ps_malloc(frameBytes));
  incomingFrame = static_cast<uint8_t*>(ps_malloc(frameBytes));
  bodyBuffer = static_cast<uint8_t*>(ps_malloc(bodyCapacityBytes));
  compressedBuffer = static_cast<uint8_t*>(ps_malloc(bodyCapacityBytes));
  inflateBuffer = static_cast<uint8_t*>(ps_malloc((rowBytes + 1) * panelHeight));
  if (!shownFrame || !incomingFrame || !bodyBuffer || !compressedBuffer || !inflateBuffer ||
      !beginPanel()) {
    Serial.println("setup_failed stage=panel");
    return;
  }
  memset(shownFrame, 0xFF, frameBytes);
  if (preferences.getBytes(SettingKey::glyphStrip, &glyphStrip, sizeof glyphStrip) !=
      sizeof glyphStrip) {
    glyphStrip = GlyphStrip();
  }
  fetchedGlyphStrip = glyphStrip;
  Serial.printf("glyph_strip name=%s source=flash\n", glyphStrip.name);
  WiFi.onEvent(noteWifiFailure, ARDUINO_EVENT_WIFI_STA_DISCONNECTED);
  WiFi.onEvent(noteWifiConnection, ARDUINO_EVENT_WIFI_STA_GOT_IP);
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);
  WiFi.setAutoReconnect(false);
  MDNS.begin("evey-terminal");
  xTaskCreatePinnedToCore(networkTask, "network", networkStackBytes, nullptr, 1, nullptr,
                          networkCore);
  if (wakeCause != ESP_SLEEP_WAKEUP_TIMER && wakeCause != ESP_SLEEP_WAKEUP_EXT1) {
    requestCurrentFrame("boot", true);
    return;
  }
  wokeOnSchedule = wakeCause == ESP_SLEEP_WAKEUP_TIMER;
  Serial.printf("wake cause=%s unix=%ld\n", wokeOnSchedule ? "schedule" : "key",
                (long)time(nullptr));
  for (uint8_t timerIndex = 0; wokeOnSchedule && timerIndex < timerCount; timerIndex++) {
    const Timer& timer = timers[timerIndex];
    if (endsWithinWakeLead(timer, time(nullptr))) {
      awaitedTimerEndsAtUnixSeconds = timer.endsAtUnixSeconds;
    }
  }
  if (!restoreShownFrame()) {
    shownFrameId[0] = '\0';
    moveStopCount = 0;
    highlightedStop = -1;
  }
  configurePartialRefresh();
  if (pressAwaitsRetry) {
    frameUnanswered = true;
    pendingRequest.startUs = micros();
    pressRetryAtMs = millis();
  }
  for (uint8_t keyIndex = 0; keyIndex < std::size(keyInputs); keyIndex++) {
    if (!(wakeKeys & 1ULL << keyInputs[keyIndex].pin)) continue;
    keyInputs[keyIndex].down = true;
    keyInputs[keyIndex].changeMs = millis();
    if (static_cast<Key>(keyIndex) != Key::move) handleKeyEdge(static_cast<Key>(keyIndex));
  }
  if (wokeOnSchedule && !pressAwaitsRetry) requestScheduledFrame(time(nullptr));
}

void loop() {
  pollInput(false);
  Reply reply;
  if (xQueueReceive(replies, &reply, 0) == pdTRUE) {
    if (pendingRequest.sequence == 0) showCurrentFrame(reply);
    else showPress(reply);
  }
  if (glyphStripFetched) {
    glyphStrip = fetchedGlyphStrip;
    glyphStripFetched = false;
    for (Timer& timer : timers) timer.shownMinutes = -1;
  }
  const time_t now = time(nullptr);
  ringEndedTimers(now);
  if (pressQueued) {
    pressQueued = false;
    sendPress(queuedKey, queuedEdgeUs);
  }
  if (undoQueued && undoLastPress(undoEdgeUs)) undoQueued = false;
  if (!panelPowered) {
    if (drawTimers(now)) refreshPartially();
    if (moveQueued) {
      moveQueued = false;
      moveHighlight(moveEdgeUs);
    }
    const bool pressUnanswered = frameUnanswered && pendingRequest.sequence != 0;
    if (pressUnanswered && micros() - pendingRequest.startUs >= stampAfterUnansweredUs) showStamp();
  }
  if (pressAwaitsRetry && (int32_t)(millis() - pressRetryAtMs) >= 0) {
    pressAwaitsRetry = false;
    pendingRequest.waitsForWifi = true;
    xQueueSend(requests, &pendingRequest, 0);
  }
  if (currentFrameDue && !frameUnanswered) {
    currentFrameDue = false;
    requestCurrentFrame("timer", false);
  }
  if (nextWakeUnixSeconds != 0 && now >= nextWakeUnixSeconds && !frameUnanswered) {
    requestScheduledFrame(now);
  }
  if (sleepDue(now)) sleepDeeply(now);
}
