#include <Seeed_GFX.h>
#include <font/GFXFF/FreeSans18pt7b.h>
#include <font/GFXFF/FreeSansBold24pt7b.h>

Seeed_GFX display(Seeed_Product::reTerminal_E1001);

constexpr uint8_t buzzerPin = 45;
constexpr uint32_t buzzerFrequencyHz = 2700;
constexpr uint32_t beepDurationMs = 60;
constexpr uint32_t debounceMs = 40;

constexpr uint16_t statusX = 40;
constexpr uint16_t statusY = 160;
constexpr uint16_t statusWidth = 720;
constexpr uint16_t statusHeight = 280;

struct Key {
  uint8_t pin;
  const char* name;
  bool pressed;
  uint32_t lastChangeMs;
  uint32_t pressCount;
};

Key keys[] = {
    {5, "Left (KEY2)", false, 0, 0},
    {4, "Middle (KEY1)", false, 0, 0},
    {3, "Right, green (KEY0)", false, 0, 0},
};

uint32_t lastPartialMs = 0;
uint32_t lastKeyToFrameMs = 0;

void drawStatus(const Key& pressedKey) {
  display.fillRect(statusX, statusY, statusWidth, statusHeight, TFT_WHITE);
  display.drawRect(statusX, statusY, statusWidth, statusHeight, TFT_BLACK);
  display.setTextDatum(TL_DATUM);
  display.setTextColor(TFT_BLACK);
  display.setFreeFont(&FreeSansBold24pt7b);
  display.drawString(pressedKey.name, statusX + 24, statusY + 24);
  display.setFreeFont(&FreeSans18pt7b);
  char line[96];
  snprintf(line, sizeof line, "Presses  L %lu   M %lu   R %lu",
           (unsigned long)keys[0].pressCount, (unsigned long)keys[1].pressCount,
           (unsigned long)keys[2].pressCount);
  display.drawString(line, statusX + 24, statusY + 110);
  snprintf(line, sizeof line, "Previous: partial %lu ms, key to frame %lu ms",
           (unsigned long)lastPartialMs, (unsigned long)lastKeyToFrameMs);
  display.drawString(line, statusX + 24, statusY + 180);
}

void onPress(Key& key, uint32_t keyEdgeMs) {
  key.pressCount++;
  tone(buzzerPin, buzzerFrequencyHz, beepDurationMs);
  drawStatus(key);
  const uint32_t refreshStartMs = millis();
  const GfxResult result = display.refreshPartial(statusX, statusY, statusWidth, statusHeight);
  const uint32_t refreshEndMs = millis();
  lastPartialMs = refreshEndMs - refreshStartMs;
  lastKeyToFrameMs = refreshEndMs - keyEdgeMs;
  Serial.printf("key=%u count=%lu partial_ms=%lu key_to_frame_ms=%lu ok=%d %s\n", key.pin,
                (unsigned long)key.pressCount, (unsigned long)lastPartialMs,
                (unsigned long)lastKeyToFrameMs, result.ok(), result.ok() ? "" : result.message);
}

void setup() {
  Serial.begin(115200);
  for (Key& key : keys) pinMode(key.pin, INPUT_PULLUP);

  if (!display.begin()) {
    Serial.println(display.lastResult().message);
    return;
  }
  const DisplayCapabilities capabilities = display.capabilities();
  Serial.printf("partial=%d fast=%d x_align=%u y_align=%u\n", capabilities.partialRefresh,
                capabilities.fastRefresh, capabilities.partialXAlignment,
                capabilities.partialYAlignment);

  display.fillScreen(TFT_WHITE);
  display.fillRect(0, 0, display.width(), 92, TFT_BLACK);
  display.setTextDatum(MC_DATUM);
  display.setTextColor(TFT_WHITE);
  display.setFreeFont(&FreeSansBold24pt7b);
  display.drawString("evey bring-up", display.width() / 2, 46);
  display.setTextColor(TFT_BLACK);
  display.setFreeFont(&FreeSans18pt7b);
  display.drawString("Press each key: it beeps and redraws the box", display.width() / 2, 126);
  const uint32_t refreshStartMs = millis();
  const GfxResult result = display.refresh();
  Serial.printf("full_ms=%lu ok=%d\n", (unsigned long)(millis() - refreshStartMs), result.ok());
}

void loop() {
  const uint32_t nowMs = millis();
  for (Key& key : keys) {
    const bool pressed = digitalRead(key.pin) == LOW;
    if (pressed == key.pressed || nowMs - key.lastChangeMs < debounceMs) continue;
    key.pressed = pressed;
    key.lastChangeMs = nowMs;
    if (pressed) onPress(key, nowMs);
  }
}
