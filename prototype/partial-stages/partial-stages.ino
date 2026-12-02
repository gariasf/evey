#include <Seeed_GFX.h>
#include <panel/Panel_EPaper.h>
#include <font/GFXFF/FreeSansBold24pt7b.h>
#include <initializer_list>

Seeed_GFX display(Seeed_Product::reTerminal_E1001);

constexpr uint8_t resetPin = 12;
constexpr uint8_t busyPin = 13;
constexpr uint16_t panelWidth = 800;
constexpr uint16_t panelHeight = 480;
constexpr size_t rowBytes = panelWidth / 8;
constexpr size_t frameBytes = rowBytes * panelHeight;
constexpr uint32_t busyTimeoutUs = 30000000;
constexpr uint8_t runsPerSeries = 2;

enum class Variant { Stock, PowerCycled, Powered };

struct Window {
  uint16_t x;
  uint16_t y;
  uint16_t width;
  uint16_t height;
};

constexpr Window statusWindow = {40, 160, 720, 280};
constexpr Window fullWindow = {0, 0, panelWidth, panelHeight};

struct Stages {
  float drawMs;
  float resetMs;
  float powerOnMs;
  float transferMs;
  float refreshMs;
  float powerOffMs;
  float sleepMs;
};

IBus* bus = nullptr;
uint8_t* frameBuffer = nullptr;
uint8_t* shownFrame = nullptr;

float elapsedMs(uint32_t startUs) { return (micros() - startUs) / 1000.0f; }

void waitReady() {
  const uint32_t startUs = micros();
  while (digitalRead(busyPin) == LOW && micros() - startUs < busyTimeoutUs) {
  }
}

void command(uint8_t code, std::initializer_list<uint8_t> data = {}) {
  bus->writeCommand(code);
  for (uint8_t value : data) bus->writeData(value);
}

float hardwareReset() {
  const uint32_t startUs = micros();
  digitalWrite(resetPin, LOW);
  delay(10);
  digitalWrite(resetPin, HIGH);
  delay(10);
  waitReady();
  command(0x00, {0x1F});
  command(0xE0, {0x02});
  command(0xE5, {0x6E});
  return elapsedMs(startUs);
}

void loadPartialLut(uint8_t framesPerPhase) {
  command(0x00, {0x3F});
  command(0x01, {0x07, 0x17, 0x3F, 0x3F, 0x09});
  command(0x06, {0x17, 0x17, 0x28, 0x17});
  command(0x30, {0x06});
  command(0x82, {0x16});
  command(0x61, {panelWidth >> 8, panelWidth & 0xFF, panelHeight >> 8, panelHeight & 0xFF});
  command(0xE0, {0x00});
  const uint8_t levelsByTable[] = {0x00, 0x00, 0x60, 0x90, 0x00, 0x00};
  for (uint8_t table = 0; table < sizeof levelsByTable; table++) {
    uint8_t lut[42] = {levelsByTable[table], framesPerPhase, framesPerPhase, 0, 0, 1};
    bus->writeCommand(0x20 + table);
    bus->writeData(lut, sizeof lut);
  }
}

float powerOn(uint32_t settleMs) {
  const uint32_t startUs = micros();
  command(0x04);
  delay(settleMs);
  waitReady();
  return elapsedMs(startUs);
}

float powerOff() {
  const uint32_t startUs = micros();
  command(0x02);
  delay(1);
  waitReady();
  return elapsedMs(startUs);
}

float deepSleep() {
  const uint32_t startUs = micros();
  command(0x07, {0xA5});
  delay(100);
  return elapsedMs(startUs);
}

float transfer(const Window& window) {
  const uint32_t startUs = micros();
  const uint16_t xEnd = window.x + window.width - 1;
  const uint16_t yEnd = window.y + window.height - 1;
  command(0x50, {0xA9, 0x07});
  command(0x91);
  command(0x90, {uint8_t(window.x >> 8), uint8_t(window.x), uint8_t(xEnd >> 8), uint8_t(xEnd),
                 uint8_t(window.y >> 8), uint8_t(window.y), uint8_t(yEnd >> 8), uint8_t(yEnd),
                 0x01});
  const size_t firstByte = window.x / 8;
  const size_t windowRowBytes = window.width / 8;
  bus->writeCommand(0x10);
  for (uint16_t row = 0; row < window.height; row++) {
    bus->writeData(shownFrame + (window.y + row) * rowBytes + firstByte, windowRowBytes);
  }
  bus->writeCommand(0x13);
  for (uint16_t row = 0; row < window.height; row++) {
    bus->writeData(frameBuffer + (window.y + row) * rowBytes + firstByte, windowRowBytes);
  }
  return elapsedMs(startUs);
}

float refresh(const Window& window) {
  const uint32_t startUs = micros();
  command(0x12);
  delay(1);
  waitReady();
  const float refreshMs = elapsedMs(startUs);
  const size_t firstByte = window.x / 8;
  for (uint16_t row = 0; row < window.height; row++) {
    const size_t offset = (window.y + row) * rowBytes + firstByte;
    memcpy(shownFrame + offset, frameBuffer + offset, window.width / 8);
  }
  return refreshMs;
}

float draw(const Window& window, const char* label, uint8_t run) {
  const uint32_t startUs = micros();
  const bool inverted = run % 2 == 1;
  const uint16_t background = inverted ? TFT_BLACK : TFT_WHITE;
  const uint16_t foreground = inverted ? TFT_WHITE : TFT_BLACK;
  display.fillRect(window.x, window.y, window.width, window.height, background);
  display.drawRect(window.x, window.y, window.width, window.height, foreground);
  display.setTextColor(foreground);
  char line[48];
  snprintf(line, sizeof line, "%s %ux%u run %u", label, window.width, window.height, run);
  display.drawString(line, window.x + 24, window.y + 24);
  return elapsedMs(startUs);
}

void runSeries(Variant variant, const char* label, const Window& window) {
  for (uint8_t run = 1; run <= runsPerSeries; run++) {
    Stages stages = {};
    stages.drawMs = draw(window, label, run);
    if (variant == Variant::Stock) {
      stages.resetMs = hardwareReset();
      stages.powerOnMs = powerOn(100);
    } else if (variant == Variant::PowerCycled) {
      stages.powerOnMs = powerOn(1);
    }
    stages.transferMs = transfer(window);
    stages.refreshMs = refresh(window);
    if (variant != Variant::Powered) stages.powerOffMs = powerOff();
    if (variant == Variant::Stock) stages.sleepMs = deepSleep();
    const float panelMs = stages.resetMs + stages.powerOnMs + stages.transferMs +
                          stages.refreshMs + stages.powerOffMs + stages.sleepMs;
    Serial.printf(
        "variant=%s window=%ux%u run=%u draw_ms=%.1f reset_ms=%.1f power_on_ms=%.1f "
        "transfer_ms=%.1f refresh_ms=%.1f power_off_ms=%.1f sleep_ms=%.1f panel_ms=%.1f\n",
        label, window.width, window.height, run, stages.drawMs, stages.resetMs,
        stages.powerOnMs, stages.transferMs, stages.refreshMs, stages.powerOffMs,
        stages.sleepMs, panelMs);
  }
}

void setup() {
  Serial.begin(115200);
  if (!display.begin()) {
    Serial.println(display.lastResult().message);
    return;
  }
  bus = &display.driverPtr()->bus();
  frameBuffer = static_cast<Panel_EPaper&>(display.panel()).frameBuffer();
  shownFrame = static_cast<uint8_t*>(malloc(frameBytes));
  pinMode(resetPin, OUTPUT);
  pinMode(busyPin, INPUT);

  display.fillScreen(TFT_WHITE);
  display.setTextDatum(TL_DATUM);
  display.setFreeFont(&FreeSansBold24pt7b);
  display.setTextColor(TFT_BLACK);
  display.drawString("evey partial stages", 40, 40);
  const uint32_t fullStartUs = micros();
  display.refresh();
  Serial.printf("variant=full_refresh panel_ms=%.1f\n", elapsedMs(fullStartUs));
  memcpy(shownFrame, frameBuffer, frameBytes);

  const uint8_t framesPerPhaseSweep[] = {20, 15, 10};
  for (uint8_t framesPerPhase : framesPerPhaseSweep) {
    hardwareReset();
    loadPartialLut(framesPerPhase);
    powerOn(1);
    char label[32];
    snprintf(label, sizeof label, "lut_%u_frames", 2 * framesPerPhase);
    runSeries(Variant::Powered, label, statusWindow);
    powerOff();
  }
  deepSleep();
  Serial.println("done");
}

void loop() {}
