import { Capacitor, registerPlugin } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';
import { useEffect, useRef, useState } from 'react';

type EntryKeyboard = 'amount' | 'text' | 'idle' | 'date';
type NativeImeMode = 'show' | 'hide' | 'hideForAmount' | 'date';

const QuickEntryIme = registerPlugin<{
  setMode(options: { mode: NativeImeMode }): Promise<void>;
  addListener(event: 'dateClosed', listener: () => void): Promise<PluginListenerHandle>;
}>('QuickEntryIme');

function setImeMode(mode: NativeImeMode) {
  return QuickEntryIme.setMode({ mode }).catch(() => {
    // The WebView still has its normal input and date behavior if the bridge closes.
  });
}

export function useQuickEntryKeyboard(active: boolean) {
  const android = Capacitor.getPlatform() === 'android' && Capacitor.isPluginAvailable('QuickEntryIme');
  const [keyboard, updateKeyboard] = useState<EntryKeyboard>('amount');
  const [textRequest, setTextRequest] = useState(0);
  const idleEditor = useRef<HTMLDivElement>(null);
  const intent = useRef(0);
  const activeRef = useRef(active);
  activeRef.current = active;

  useEffect(() => {
    if (!android) return;
    let disposed = false;
    let listener: PluginListenerHandle | undefined;
    void QuickEntryIme.addListener('dateClosed', () => {
      updateKeyboard(current => current === 'date' ? 'idle' : current);
    }).then(handle => {
      if (disposed) void handle.remove();
      else listener = handle;
    }).catch(() => {});
    return () => {
      disposed = true;
      intent.current += 1;
      void listener?.remove();
      void setImeMode('hide');
    };
  }, [android]);

  useEffect(() => {
    if (!android) return;
    if (!active || keyboard === 'amount' || keyboard === 'date') {
      void setImeMode(active && keyboard === 'date' ? 'date' : 'hide');
      return;
    }
    const frame = requestAnimationFrame(() => {
      if (keyboard === 'idle') idleEditor.current?.focus({ preventScroll: true });
      void setImeMode('show');
    });
    return () => cancelAnimationFrame(frame);
  }, [active, android, keyboard, textRequest]);

  function setKeyboard(next: EntryKeyboard) {
    intent.current += 1;
    updateKeyboard(next);
  }

  function editAmount() {
    const requested = ++intent.current;
    if (!android || keyboard === 'amount') {
      updateKeyboard('amount');
      return;
    }
    void setImeMode('hideForAmount').then(() => {
      if (intent.current === requested && activeRef.current) updateKeyboard('amount');
    });
  }

  function requestKeyboard(next: 'text' | 'idle') {
    setKeyboard(next);
    setTextRequest(previous => previous + 1);
  }

  return { android, keyboard, setKeyboard, editAmount, requestKeyboard, idleEditor };
}
