// Native-only: a slider like the web's ui/slider, from 0 to 1 (drag or tap; reports the value when you let go)
import { useState, type ReactNode } from 'react';
import { View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';

export function Slider({
  value,
  onCommit,
  label,
  track,
}: {
  value: number;
  onCommit: (value: number) => void;
  label?: string;
  // drawn instead of the filled track
  track?: ReactNode;
}) {
  const [width, setWidth] = useState(1);
  const [dragging, setDragging] = useState<number | null>(null);
  const shown = dragging ?? value;
  const at = (x: number) => Math.round(Math.min(1, Math.max(0, x / width)) * 100) / 100;

  // a sideways drag moves it and a vertical one scrolls the page instead
  const drag = Gesture.Pan()
    .runOnJS(true)
    .activeOffsetX([-5, 5])
    .failOffsetY([-5, 5])
    .onUpdate((e) => setDragging(at(e.x)))
    .onEnd((e) => onCommit(at(e.x)))
    .onFinalize(() => setDragging(null));
  const tap = Gesture.Tap()
    .runOnJS(true)
    .onEnd((e) => onCommit(at(e.x)));
  const gesture = Gesture.Race(drag, tap);

  return (
    <GestureDetector gesture={gesture}>
      <View
        accessibilityRole="adjustable"
        accessibilityLabel={label}
        accessibilityValue={{ min: 0, max: 100, now: Math.round(shown * 100) }}
        onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
        className="h-11 justify-center"
      >
        {track ?? (
          <View className="h-1.5 overflow-hidden rounded-full bg-muted">
            <View className="h-1.5 bg-primary" style={{ width: `${shown * 100}%` }} />
          </View>
        )}
        <View
          className="absolute size-5 -translate-x-2.5 rounded-full bg-primary"
          style={{ left: `${shown * 100}%` }}
        />
      </View>
    </GestureDetector>
  );
}
