import { useId } from "react";
import { IconPlus as Plus, IconTrash as Trash, IconVolume as Volume } from "@tabler/icons-react";
import { Button } from "@/components/ui/knowns/button";
import { Field, Input } from "@/components/ui/knowns/input";
import { SegmentedControl } from "@/components/ui/knowns/segmented-control";
import { Select } from "@/components/ui/knowns/select";
import { Switch } from "@/components/ui/knowns/switch";
import { previewAlarmSound } from "@/lib/alarm-preview";
import { t, useLanguage } from "@/lib/i18n";
import type { AlarmSoundId, TimerMode, TimerOptions, TimerStyle } from "@/types";

const DEFAULT_PRESETS = [5, 15, 25];

const SOUND_OPTIONS: { value: AlarmSoundId; label: string }[] = [
  { value: "chime", label: "Chime" },
  { value: "birds", label: "Birds" },
  { value: "soft", label: "Gentle" },
  { value: "none", label: "Silent" },
];

function SwitchRow({ id, label, hint, checked, onChange }: { id: string; label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <label htmlFor={id} className="text-[13px] leading-snug">
        {label}
        {hint && <span className="block text-[11.5px] text-muted-foreground">{hint}</span>}
      </label>
      <Switch id={id} checked={checked} onCheckedChange={onChange} aria-label={label} />
    </div>
  );
}

function clampInt(raw: string, min: number, max: number): number | null {
  if (raw.trim() === "") return null;
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n)) return null;
  return Math.max(min, Math.min(max, n));
}

export function TimerOptionsForm({ value, onChange }: { value: TimerOptions | undefined; onChange: (next: TimerOptions | undefined) => void }) {
  useLanguage();
  const uid = useId();
  const o = value ?? {};
  const mode: TimerMode = o.mode ?? "pomodoro";
  const style: TimerStyle = o.style ?? "clean";
  const workMin = o.workMin ?? 25;
  const breakMin = o.breakMin ?? 5;
  const longBreakMin = o.longBreakMin ?? 15;
  const presets = o.presets && o.presets.length > 0 ? o.presets : DEFAULT_PRESETS;
  const waitForTap = o.waitForTap ?? true;
  const showHistory = o.showHistory ?? true;
  const sound: AlarmSoundId = o.sound ?? "chime";

  const set = (patch: Partial<TimerOptions>) => {
    const next: TimerOptions = { ...o, ...patch };
    if (next.mode === "pomodoro") delete next.mode;
    if (next.style === "clean") delete next.style;
    if (next.workMin === 25) delete next.workMin;
    if (next.breakMin === 5) delete next.breakMin;
    if (next.longBreakMin === 15) delete next.longBreakMin;
    if (next.waitForTap === true) delete next.waitForTap;
    if (next.showHistory === true) delete next.showHistory;
    if (next.sound === "chime") delete next.sound;
    for (const k of Object.keys(next) as (keyof TimerOptions)[]) {
      const v = next[k];
      if (v === undefined || v === "" || (Array.isArray(v) && v.length === 0)) delete next[k];
    }
    onChange(Object.keys(next).length ? next : undefined);
  };

  const updatePreset = (index: number, raw: string) => {
    const n = clampInt(raw, 1, 180);
    if (n === null) return;
    const next = presets.map((m, i) => (i === index ? n : m));
    set({ presets: next });
  };

  const removePreset = (index: number) => {
    if (presets.length <= 1) return;
    set({ presets: presets.filter((_, i) => i !== index) });
  };

  const addPreset = () => {
    if (presets.length >= 4) return;
    const suggestions = [5, 10, 15, 25, 30, 45, 60];
    const pick = suggestions.find((m) => !presets.includes(m)) ?? 10;
    set({ presets: [...presets, pick] });
  };

  return (
    <div className="flex flex-col gap-3">
      <Field label={t("Timer mode")} id={`${uid}-mode`}>
        <SegmentedControl
          size="sm"
          aria-label={t("Timer mode")}
          className="w-full"
          value={mode}
          onValueChange={(v) => set({ mode: v as TimerMode })}
          options={[
            { value: "pomodoro", label: t("Pomodoro") },
            { value: "quick", label: t("Quick timer") },
          ]}
        />
      </Field>

      <Field label={t("Timer look")} id={`${uid}-style`} hint={style === "dither" ? t("Bayer ordered-dither ASCII digits and halftone progress bar.") : t("Crisp tabular digits with a progress ring or bar.")}>
        <SegmentedControl
          size="sm"
          aria-label={t("Timer look")}
          className="w-full"
          value={style}
          onValueChange={(v) => set({ style: v as TimerStyle })}
          options={[
            { value: "clean", label: t("Clean") },
            { value: "dither", label: t("Dither") },
          ]}
        />
      </Field>

      {mode === "pomodoro" ? (
        <>
          <div className="grid grid-cols-3 gap-2">
            <Field label={t("Focus (min)")} id={`${uid}-work`}>
              <Input
                id={`${uid}-work`}
                size="sm"
                type="number"
                min={1}
                max={120}
                value={workMin}
                onChange={(e) => {
                  const n = clampInt(e.target.value, 1, 120);
                  if (n !== null) set({ workMin: n });
                }}
              />
            </Field>
            <Field label={t("Break (min)")} id={`${uid}-break`}>
              <Input
                id={`${uid}-break`}
                size="sm"
                type="number"
                min={1}
                max={60}
                value={breakMin}
                onChange={(e) => {
                  const n = clampInt(e.target.value, 1, 60);
                  if (n !== null) set({ breakMin: n });
                }}
              />
            </Field>
            <Field label={t("Long break")} id={`${uid}-long`}>
              <Input
                id={`${uid}-long`}
                size="sm"
                type="number"
                min={1}
                max={60}
                value={longBreakMin}
                onChange={(e) => {
                  const n = clampInt(e.target.value, 1, 60);
                  if (n !== null) set({ longBreakMin: n });
                }}
              />
            </Field>
          </div>

          <div className="flex flex-col gap-2.5">
            <SwitchRow
              id={`${uid}-wait`}
              label={t("Wait for tap before next phase")}
              hint={t("Pause after each focus or break phase until you tap Start.")}
              checked={waitForTap}
              onChange={(v) => set({ waitForTap: v })}
            />
            <SwitchRow
              id={`${uid}-hist`}
              label={t("Show 7-day focus history")}
              hint={t("Mini bar chart of completed focus minutes on larger tiles.")}
              checked={showHistory}
              onChange={(v) => set({ showHistory: v })}
            />
          </div>
        </>
      ) : (
        <Field label={t("Presets (minutes)")} id={`${uid}-p0`} hint={t("Up to 4 quick durations from 1 to 180 minutes.")}>
          <div className="flex flex-col gap-2">
            <div className="grid grid-cols-2 gap-2">
              {presets.map((m, i) => (
                <div key={i} className="flex items-center gap-1.5">
                  <Input
                    id={i === 0 ? `${uid}-p0` : `${uid}-p${i}`}
                    size="sm"
                    type="number"
                    min={1}
                    max={180}
                    value={m}
                    aria-label={t("Preset {n} (minutes)", { n: i + 1 })}
                    onChange={(e) => updatePreset(i, e.target.value)}
                  />
                  {presets.length > 1 && (
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<Trash />}
                      aria-label={t("Remove preset {n}", { n: i + 1 })}
                      onClick={() => removePreset(i)}
                    />
                  )}
                </div>
              ))}
            </div>
            {presets.length < 4 && (
              <Button size="sm" variant="secondary" icon={<Plus />} onClick={addPreset}>
                {t("Add preset")}
              </Button>
            )}
          </div>
        </Field>
      )}

      <Field label={t("Completion sound")} id={`${uid}-sound`}>
        <div className="flex items-center gap-2">
          <Select
            id={`${uid}-sound`}
            size="sm"
            value={sound}
            onChange={(e) => set({ sound: e.target.value as AlarmSoundId })}
            options={SOUND_OPTIONS.map((opt) => ({ value: opt.value, label: t(opt.label) }))}
          />
          {sound !== "none" && (
            <Button
              size="sm"
              variant="secondary"
              icon={<Volume />}
              aria-label={t("Test sound")}
              title={t("Test sound")}
              onClick={() => previewAlarmSound(sound)}
            />
          )}
        </div>
      </Field>

      <Field label={t("Caption")} id={`${uid}-label`} optional={t("Optional")}>
        <Input
          id={`${uid}-label`}
          size="sm"
          value={o.label ?? ""}
          maxLength={40}
          placeholder={t("E.g. Deep work")}
          onChange={(e) => set({ label: e.target.value })}
        />
      </Field>
    </div>
  );
}
