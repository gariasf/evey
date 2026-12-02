#include <Seeed_GFX.h>
#include <panel/Panel_EPaper.h>
#include <font/GFXFF/FreeSans9pt7b.h>
#include <font/GFXFF/FreeSans12pt7b.h>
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

struct Waveform {
  const char* name;
  bool fromOtp;
  uint8_t pll;
};

const Waveform waveforms[] = {
    {"OTP at 110 C (Seeed_GFX2)", true, 0},
    {"LUT 20 frames, PLL 0x06", false, 0x06},
    {"LUT 20 frames, PLL 0x08", false, 0x08},
    {"LUT 20 frames, PLL 0x0A", false, 0x0A},
    {"LUT 20 frames, PLL 0x0C", false, 0x0C},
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
}

void initWaveform(const Waveform& waveform) {
  hardwareReset();
  if (waveform.fromOtp) {
    command(0x00, {0x1F});
    command(0xE0, {0x02});
    command(0xE5, {0x6E});
    return;
  }
  command(0x00, {0x3F});
  command(0x01, {0x07, 0x17, 0x3F, 0x3F, 0x09});
  command(0x06, {0x17, 0x17, 0x28, 0x17});
  command(0x30, {waveform.pll});
  command(0x82, {0x16});
  command(0x61, {panelWidth >> 8, panelWidth & 0xFF, panelHeight >> 8, panelHeight & 0xFF});
  const uint8_t levelsByTable[] = {0x00, 0x00, 0x60, 0x90, 0x00, 0x00};
  for (uint8_t table = 0; table < sizeof levelsByTable; table++) {
    const uint8_t lut[42] = {levelsByTable[table], 10, 10, 0, 0, 1};
    command(0x20 + table);
    send(true, lut, sizeof lut);
  }
}

float powerOn() {
  const uint32_t startUs = micros();
  command(0x04);
  delay(1);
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

float transferFrame() {
  const uint32_t startUs = micros();
  command(0x50, {0xA9, 0x07});
  command(0x91);
  command(0x90, {0, 0, (panelWidth - 1) >> 8, (panelWidth - 1) & 0xFF, 0, 0,
                 (panelHeight - 1) >> 8, (panelHeight - 1) & 0xFF, 0x01});
  command(0x10);
  send(true, shownFrame, frameBytes);
  command(0x13);
  send(true, frameBuffer, frameBytes);
  return elapsedMs(startUs);
}

float refresh() {
  const uint32_t startUs = micros();
  command(0x12);
  delay(1);
  waitReady();
  memcpy(shownFrame, frameBuffer, frameBytes);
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
  char line[128];
  snprintf(line, sizeof line, "%s   |   partials since full: %lu",
           waveforms[waveformIndex].name, (unsigned long)partialsSinceFull);
  display.drawString(line, 16, 430);
  display.drawString(lastTiming, 16, 454);
}

void fullRefresh() {
  partialsSinceFull = 0;
  drawStepScreen();
  hardwareReset();
  command(0x00, {0x1F});
  command(0xE0, {0x00});
  powerOn();
  transferFrame();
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
  const float transferMs = transferFrame();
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
  if (pressedNow(leftKey, nowMs) || serialKey == 'l') {
    tone(buzzerPin, buzzerFrequencyHz, beepDurationMs);
    fullRefresh();
  }
}
