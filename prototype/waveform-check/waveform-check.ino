#include <Seeed_GFX.h>
#include <panel/Panel_EPaper.h>
#include <font/GFXFF/FreeSans9pt7b.h>
#include <font/GFXFF/FreeSans12pt7b.h>
#include <font/GFXFF/FreeSansBold18pt7b.h>
#include <font/GFXFF/FreeSansBold24pt7b.h>
#include <initializer_list>

Seeed_GFX display(Seeed_Product::reTerminal_E1001);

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
constexpr uint32_t busyTimeoutUs = 30000000;
constexpr uint32_t spiClockHz = 10000000;
constexpr uint8_t framesPerRefresh = 20;
constexpr uint8_t forcedCelsius = 110;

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
constexpr uint8_t forceTemperature = 0xE5;
}

namespace PanelSetting {
constexpr uint8_t lutFromOtp = 0x1F;
constexpr uint8_t lutFromRegisters = 0x3F;
}

namespace Cascade {
constexpr uint8_t sensorTemperature = 0x00;
constexpr uint8_t fixedTemperature = 0x02;
}

struct Waveform {
  const char* name;
  bool fromOtp;
  uint8_t frameRate;
  bool oneWay;
  bool newPlaneOnly;
};

const Waveform waveforms[] = {
    {.name = "Seeed_GFX2's waveform: OTP at 110 C", .fromOtp = true},
    {.name = "Balanced 10+10 frames, PLL 0x08", .frameRate = 0x08},
    {.name = "One-way 20 frames, PLL 0x08", .frameRate = 0x08, .oneWay = true},
    {.name = "One-way 20 frames, PLL 0x06", .frameRate = 0x06, .oneWay = true},
    {.name = "One-way 20 frames, PLL 0x0A", .frameRate = 0x0A, .oneWay = true},
    {.name = "One-way 20 frames, PLL 0x08, new plane only",
     .frameRate = 0x08,
     .oneWay = true,
     .newPlaneOnly = true},
};
constexpr uint8_t waveformCount = sizeof waveforms / sizeof waveforms[0];

struct Key {
  uint8_t pin;
  bool pressed;
  uint32_t lastChangeMs;
};

Key leftKey = {5, false, 0};
Key middleKey = {4, false, 0};
Key rightKey = {3, false, 0};

uint8_t* frameBuffer = nullptr;
uint8_t* shownFrame = nullptr;
uint8_t waveformIndex = 0;
bool controllerHoldsShownFrame = false;
bool secondStep = false;
uint32_t partialsSinceFull = 0;
char lastTiming[96] = "no partial yet";

float elapsedMs(uint32_t startUs) { return (micros() - startUs) / 1000.0f; }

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

void initWaveform(const Waveform& waveform) {
  hardwareReset();
  if (waveform.fromOtp) {
    command(Command::panelSetting, {PanelSetting::lutFromOtp});
    command(Command::cascade, {Cascade::fixedTemperature});
    command(Command::forceTemperature, {forcedCelsius});
    return;
  }
  command(Command::panelSetting, {PanelSetting::lutFromRegisters});
  command(Command::powerSetting, {0x07, 0x17, 0x3F, 0x3F, 0x09});
  command(Command::boosterSoftStart, {0x17, 0x17, 0x28, 0x17});
  command(Command::frameRate, {waveform.frameRate});
  command(Command::vcomDc, {0x16});
  command(Command::resolution,
          {panelWidth >> 8, panelWidth & 0xFF, panelHeight >> 8, panelHeight & 0xFF});
  const uint8_t toWhiteLevels = waveform.oneWay ? 0x80 : 0x60;
  const uint8_t toBlackLevels = waveform.oneWay ? 0x40 : 0x90;
  const uint8_t levelsByTable[] = {0x00, 0x00, toWhiteLevels, toBlackLevels, 0x00, 0x00};
  const uint8_t firstPhaseFrames = waveform.oneWay ? framesPerRefresh : framesPerRefresh / 2;
  const uint8_t secondPhaseFrames = waveform.oneWay ? 0 : framesPerRefresh / 2;
  for (uint8_t table = 0; table < sizeof levelsByTable; table++) {
    const uint8_t lut[42] = {levelsByTable[table], firstPhaseFrames, secondPhaseFrames, 0, 0, 1};
    command(Command::firstLut + table);
    send(true, lut, sizeof lut);
  }
}

float powerOn() {
  const uint32_t startUs = micros();
  command(Command::powerOn);
  delay(1);
  waitReady();
  return elapsedMs(startUs);
}

float powerOff() {
  const uint32_t startUs = micros();
  command(Command::powerOff);
  delay(1);
  waitReady();
  return elapsedMs(startUs);
}

float transferFrame(bool newPlaneOnly) {
  const uint32_t startUs = micros();
  command(Command::borderAndDataInterval, {0xA9, 0x07});
  command(Command::partialIn);
  command(Command::partialWindow, {0, 0, (panelWidth - 1) >> 8, (panelWidth - 1) & 0xFF, 0, 0,
                                   (panelHeight - 1) >> 8, (panelHeight - 1) & 0xFF, 0x01});
  if (!newPlaneOnly || !controllerHoldsShownFrame) {
    command(Command::oldPlane);
    send(true, shownFrame, frameBytes);
  }
  command(Command::newPlane);
  send(true, frameBuffer, frameBytes);
  return elapsedMs(startUs);
}

float refresh() {
  const uint32_t startUs = micros();
  command(Command::refresh);
  delay(1);
  waitReady();
  memcpy(shownFrame, frameBuffer, frameBytes);
  controllerHoldsShownFrame = true;
  return elapsedMs(startUs);
}

void drawTimer(uint16_t x, uint16_t y, const char* time) {
  display.drawRect(x, y, 220, 130, TFT_BLACK);
  display.drawRect(x + 1, y + 1, 218, 128, TFT_BLACK);
  display.setFreeFont(&FreeSans9pt7b);
  display.drawString("Timer", x + 16, y + 14);
  display.setFreeFont(&FreeSansBold24pt7b);
  display.drawString(time, x + 40, y + 56);
}

void drawGrid(uint16_t x, uint16_t y, const char* const cells[12]) {
  constexpr uint16_t cellWidth = 120;
  constexpr uint16_t cellHeight = 44;
  display.setFreeFont(&FreeSans9pt7b);
  for (uint8_t row = 0; row < 3; row++) {
    for (uint8_t column = 0; column < 4; column++) {
      const uint16_t cellX = x + column * cellWidth;
      const uint16_t cellY = y + row * cellHeight;
      display.drawRect(cellX, cellY, cellWidth + 1, cellHeight + 1, TFT_BLACK);
      display.drawString(cells[row * 4 + column], cellX + 8, cellY + 14);
    }
  }
}

void drawStepScreen() {
  static const char* const firstCells[12] = {"Stock",  "Pot",    "Low",    "12 min",
                                             "Kombu",  "Bowl",   "Soak",   "Done",
                                             "Onion",  "Board",  "Slice",  "Next"};
  static const char* const secondCells[12] = {"Jug",    "Sieve",  "Strain", "Now",
                                              "Solids", "Bin",    "Press",  "1 min",
                                              "Stock",  "Tub",    "Cool",   "Later"};
  display.fillScreen(TFT_WHITE);
  display.fillRect(0, 0, panelWidth, 56, TFT_BLACK);
  display.setTextDatum(TL_DATUM);
  display.setTextColor(TFT_WHITE);
  display.setFreeFont(&FreeSans12pt7b);
  display.drawString(secondStep ? "Fixture broth   step 4 of 7" : "Fixture broth   step 3 of 7",
                     24, 16);
  char line[128];
  snprintf(line, sizeof line, "W%u  #%lu", waveformIndex + 1, (unsigned long)partialsSinceFull);
  display.setTextDatum(TR_DATUM);
  display.setFreeFont(&FreeSansBold18pt7b);
  display.drawString(line, panelWidth - 24, 10);
  display.setTextDatum(TL_DATUM);
  display.setTextColor(TFT_BLACK);
  display.setFreeFont(&FreeSansBold24pt7b);
  display.drawString(secondStep ? "Strain into a jug" : "Simmer the stock", 24, 80);
  display.setFreeFont(&FreeSans12pt7b);
  display.drawString(secondStep ? "Press the solids gently, then discard them."
                                : "Keep it at a bare simmer with the lid ajar.",
                     24, 140);
  if (secondStep) {
    drawTimer(24, 200, "01:00");
    drawGrid(296, 196, secondCells);
  } else {
    drawGrid(24, 196, firstCells);
    drawTimer(556, 200, "12:00");
  }
  display.drawFastHLine(0, 420, panelWidth, TFT_BLACK);
  display.setFreeFont(&FreeSans9pt7b);
  snprintf(line, sizeof line, "W%u: %s   |   partials since full: %lu", waveformIndex + 1,
           waveforms[waveformIndex].name, (unsigned long)partialsSinceFull);
  display.drawString(line, 16, 430);
  display.drawString(lastTiming, 16, 454);
}

void fullRefresh() {
  partialsSinceFull = 0;
  drawStepScreen();
  hardwareReset();
  command(Command::panelSetting, {PanelSetting::lutFromOtp});
  command(Command::cascade, {Cascade::sensorTemperature});
  powerOn();
  transferFrame(false);
  const float refreshMs = refresh();
  powerOff();
  initWaveform(waveforms[waveformIndex]);
  Serial.printf("full_refresh waveform=\"%s\" refresh_ms=%.1f\n", waveforms[waveformIndex].name,
                refreshMs);
}

void partialRefresh(uint32_t keyEdgeUs) {
  secondStep = !secondStep;
  partialsSinceFull++;
  const uint32_t drawStartUs = micros();
  drawStepScreen();
  const float drawMs = elapsedMs(drawStartUs);
  const float powerOnMs = powerOn();
  const float transferMs = transferFrame(waveforms[waveformIndex].newPlaneOnly);
  const float refreshMs = refresh();
  const float keyToFrameMs = elapsedMs(keyEdgeUs);
  const float powerOffMs = powerOff();
  snprintf(lastTiming, sizeof lastTiming,
           "Last press: key to frame %.0f ms (draw %.0f, power on %.0f, transfer %.0f, refresh %.0f)",
           keyToFrameMs, drawMs, powerOnMs, transferMs, refreshMs);
  Serial.printf(
      "partial waveform=\"%s\" count=%lu key_to_frame_ms=%.1f draw_ms=%.1f power_on_ms=%.1f "
      "transfer_ms=%.1f refresh_ms=%.1f power_off_ms=%.1f\n",
      waveforms[waveformIndex].name, (unsigned long)partialsSinceFull, keyToFrameMs, drawMs,
      powerOnMs, transferMs, refreshMs, powerOffMs);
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
  if (!display.begin()) {
    Serial.println(display.lastResult().message);
    return;
  }
  frameBuffer = static_cast<Panel_EPaper&>(display.panel()).frameBuffer();
  shownFrame = static_cast<uint8_t*>(malloc(frameBytes));
  memset(shownFrame, 0xFF, frameBytes);
  display.driverPtr()->bus().end();
  pinMode(chipSelectPin, OUTPUT);
  pinMode(dataCommandPin, OUTPUT);
  pinMode(resetPin, OUTPUT);
  pinMode(busyPin, INPUT);
  digitalWrite(chipSelectPin, HIGH);
  SPI.begin(clockPin, misoPin, mosiPin, -1);
  fullRefresh();
}

void loop() {
  const uint32_t nowMs = millis();
  const uint32_t nowUs = micros();
  const int serialKey = Serial.available() ? Serial.read() : -1;
  if (pressedNow(rightKey, nowMs) || serialKey == 'r') {
    tone(buzzerPin, buzzerFrequencyHz, beepDurationMs);
    partialRefresh(nowUs);
  }
  if (pressedNow(middleKey, nowMs) || serialKey == 'm') {
    tone(buzzerPin, buzzerFrequencyHz, beepDurationMs);
    waveformIndex = (waveformIndex + 1) % waveformCount;
    fullRefresh();
  }
  if (serialKey >= '1' && serialKey < '1' + waveformCount) {
    waveformIndex = serialKey - '1';
    fullRefresh();
  }
  if (pressedNow(leftKey, nowMs) || serialKey == 'l') {
    tone(buzzerPin, buzzerFrequencyHz, beepDurationMs);
    fullRefresh();
  }
}
