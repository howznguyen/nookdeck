/** Audio devices switcher tile and bottom picker sheet (Safari 12 safe). */
import { useState } from 'preact/hooks'
import { t } from './i18n'
import { Icon } from './icon'
import { tint } from './theme'
import type { AudioDevice, AudioOptions, AudioTransport, Stats } from './types'

function deviceIcon(dev: AudioDevice | undefined, fallbackKind: 'output' | 'input'): string {
  if ((dev && dev.kind === 'input') || (!dev && fallbackKind === 'input')) return 'microphone'
  if (dev) {
    if (dev.transport === 'bluetooth') return 'headphones'
    if (/airpods|headphone|headset|earbud|buds|beats|bose|wh-|wf-/i.test(dev.name)) return 'headphones'
  }
  return 'volume'
}

function transportText(tr?: AudioTransport): string {
  if (tr === 'bluetooth') return t('Bluetooth')
  if (tr === 'usb') return 'USB'
  if (tr === 'hdmi') return 'HDMI'
  if (tr === 'builtin') return t('Built-in')
  if (tr === 'virtual') return t('Virtual')
  return ''
}

function defaultOf(list: AudioDevice[]): AudioDevice | undefined {
  for (let i = 0; i < list.length; i++) if (list[i].isDefault) return list[i]
  return list[0]
}

/** Subtle dither-matrix volume level indicator (8 columns of 3 stacked micro-dots). */
function DitherLevel(props: { level: number; muted: boolean; color?: string }) {
  const cols = 8
  const filled = props.muted ? 0 : Math.round((Math.max(0, Math.min(100, props.level)) / 100) * cols)
  const items = []
  for (let i = 0; i < cols; i++) {
    const on = i < filled
    const h = i < 2 ? 1 : i < 5 ? 2 : 3
    items.push(
      <span key={i} class={'pd-aud-dither__col' + (on ? ' pd-aud-dither__col--on' : '')} style={on && props.color ? { color: props.color } : undefined}>
        <i class={h >= 3 ? 'pd-aud-dither__px' : 'pd-aud-dither__px pd-aud-dither__px--dim'} />
        <i class={h >= 2 ? 'pd-aud-dither__px' : 'pd-aud-dither__px pd-aud-dither__px--dim'} />
        <i class="pd-aud-dither__px" />
      </span>
    )
  }
  return (
    <span class={'pd-aud-dither' + (props.muted ? ' pd-aud-dither--mute' : '')} aria-hidden="true">
      {items}
    </span>
  )
}

export interface AudioTileProps {
  devices: AudioDevice[]
  opts?: AudioOptions
  stats: Stats | null
  tw: number
  th: number
  cw?: number
  ch?: number
  scale: number
  showLabel: boolean
  color?: string
  textColor?: string
  preview?: boolean
  onSelect: (kind: 'output' | 'input', id: string) => Promise<unknown> | void
  onOpenSheet: (opts?: AudioOptions) => void
}

export function AudioTile(props: AudioTileProps) {
  const [busyId, setBusyId] = useState('')
  const show = (props.opts && props.opts.show) || 'both'
  const all = props.devices || []
  const outputs = all.filter((d) => d.kind === 'output')
  const inputs = all.filter((d) => d.kind === 'input')
  const defOut = defaultOf(outputs)
  const defIn = defaultOf(inputs)
  const accent = props.color || '#22d3ee'
  const cw = props.cw || 1
  const ch = props.ch || 1
  const large = cw >= 2 && ch >= 2 && props.tw >= 150 && props.th >= 120
  const vol = props.stats && props.stats.volume ? props.stats.volume : null

  const pick = (e: Event, kind: 'output' | 'input', id: string) => {
    e.stopPropagation()
    if (props.preview) return
    setBusyId(kind + ':' + id)
    const r = props.onSelect(kind, id)
    if (r && typeof (r as Promise<unknown>).then === 'function') {
      ;(r as Promise<unknown>).then(
        () => setBusyId(''),
        () => setBusyId('')
      )
    } else {
      window.setTimeout(() => setBusyId(''), 400)
    }
  }

  if (!large) {
    const primaryKind: 'output' | 'input' = show === 'input' ? 'input' : 'output'
    const primary = primaryKind === 'input' ? defIn : defOut
    const secondary = show === 'both' && cw >= 2 ? defIn : undefined
    const wide = cw >= 2 || props.tw >= 140
    const tiny = props.tw < 92 || props.th < 80
    const iconName = deviceIcon(primary, primaryKind)
    const iconSz = tiny ? 18 : wide ? 20 : 22
    const title = primary ? primary.name : t('No audio devices')
    const headLabel = show === 'input' ? t('Microphone') : show === 'output' ? t('Output') : t('Audio')
    const activeBg = tint(accent, 0.14) || undefined

    return (
      <button
        type="button"
        class={'pd-aud pd-aud--compact' + (wide ? ' pd-aud--wide' : '') + (tiny ? ' pd-aud--tiny' : '')}
        style={{ color: props.textColor || undefined }}
        onClick={props.preview ? undefined : () => props.onOpenSheet(props.opts)}
        aria-label={t('Audio devices') + ': ' + title}
      >
        <div class="pd-aud__top">
          <span class="pd-aud__icbox" style={primary ? { background: activeBg, color: accent } : undefined}>
            <Icon name={iconName} size={iconSz} />
          </span>
          {props.showLabel && wide ? <span class="pd-aud__kicker">{headLabel}</span> : null}
          <span class="pd-aud__spacer" />
          {vol && primaryKind === 'output' && wide ? <DitherLevel level={vol.level} muted={vol.muted} color={accent} /> : null}
          <span class={'pd-aud__dot' + (primary ? ' pd-aud__dot--on' : '')} aria-hidden="true" />
        </div>
        <div class="pd-aud__name" style={{ fontSize: Math.max(11, Math.min(15, Math.round((wide ? 13.5 : 12) * props.scale))) + 'px' }}>
          {title}
        </div>
        {secondary && props.th >= 64 ? (
          <div class="pd-aud__sub">
            <Icon name="microphone" size={11} class="pd-aud__subic" />
            <span class="pd-aud__subtxt">{secondary.name}</span>
          </div>
        ) : !wide && vol && primaryKind === 'output' && props.th >= 84 ? (
          <div class="pd-aud__foot">
            <DitherLevel level={vol.level} muted={vol.muted} color={accent} />
          </div>
        ) : null}
      </button>
    )
  }

  const showOut = show !== 'input'
  const showIn = show !== 'output'
  const activeBg = tint(accent, 0.14) || undefined
  const activeBorder = tint(accent, 0.45) || accent

  const renderSection = (kind: 'output' | 'input', list: AudioDevice[], heading: string) => (
    <div class="pd-aud__sec" key={kind}>
      {show === 'both' ? (
        <div class="pd-aud__sechead">
          <Icon name={kind === 'input' ? 'microphone' : 'volume'} size={12} class="pd-aud__secic" />
          <span>{heading}</span>
        </div>
      ) : null}
      {list.length === 0 ? (
        <div class="pd-aud__empty">{t('No devices')}</div>
      ) : (
        <div class="pd-aud__rows">
          {list.map((d) => {
            const key = kind + ':' + d.id
            const busy = busyId === key
            const tr = transportText(d.transport)
            return (
              <button
                key={key}
                type="button"
                class={'pd-aud__row' + (d.isDefault ? ' pd-aud__row--on' : '') + (busy ? ' pd-aud__row--busy' : '')}
                style={d.isDefault ? { background: activeBg, borderColor: activeBorder } : undefined}
                onClick={(e) => pick(e, kind, d.id)}
              >
                <span class={'pd-aud__dot' + (d.isDefault ? ' pd-aud__dot--on' : '')} aria-hidden="true" />
                <Icon name={deviceIcon(d, kind)} size={14} class="pd-aud__rowic" />
                <span class="pd-aud__rowname">{d.name}</span>
                {tr && props.tw >= 230 ? <span class="pd-aud__tag">{tr}</span> : null}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )

  const headerTitle = show === 'input' ? t('Microphone') : show === 'output' ? t('Output') : t('Audio devices')
  return (
    <div class="pd-aud pd-aud--full" style={{ color: props.textColor || undefined }} data-no-swipe="1">
      <div class="pd-aud__head">
        {props.showLabel ? <span class="pd-aud__title">{headerTitle}</span> : <span class="pd-aud__title" />}
        <span class="pd-aud__spacer" />
        {vol && showOut ? <DitherLevel level={vol.level} muted={vol.muted} color={accent} /> : null}
        {!props.preview ? (
          <button
            type="button"
            class="pd-aud__more"
            aria-label={t('All audio devices')}
            onClick={(e) => {
              e.stopPropagation()
              props.onOpenSheet(props.opts)
            }}
          >
            <Icon name="chevron-right" size={14} />
          </button>
        ) : null}
      </div>
      <div class="pd-aud__list" data-no-swipe="1">
        {showOut ? renderSection('output', outputs, t('Output')) : null}
        {showIn ? renderSection('input', inputs, t('Microphone')) : null}
      </div>
    </div>
  )
}

export function AudioPickerSheet(props: {
  devices: AudioDevice[]
  show?: 'both' | 'output' | 'input'
  stats: Stats | null
  onSelect: (kind: 'output' | 'input', id: string) => Promise<unknown> | void
  onClose: () => void
}) {
  const [busyId, setBusyId] = useState('')
  const show = props.show || 'both'
  const all = props.devices || []
  const outputs = all.filter((d) => d.kind === 'output')
  const inputs = all.filter((d) => d.kind === 'input')
  const vol = props.stats && props.stats.volume ? props.stats.volume : null

  const pick = (kind: 'output' | 'input', id: string) => {
    setBusyId(kind + ':' + id)
    const r = props.onSelect(kind, id)
    if (r && typeof (r as Promise<unknown>).then === 'function') {
      ;(r as Promise<unknown>).then(
        () => setBusyId(''),
        () => setBusyId('')
      )
    } else {
      window.setTimeout(() => setBusyId(''), 400)
    }
  }

  const renderGroup = (kind: 'output' | 'input', list: AudioDevice[], heading: string) => (
    <div class="pd-audsheet__group" key={kind}>
      <div class="pd-audsheet__ghead">
        <Icon name={kind === 'input' ? 'microphone' : 'volume'} size={14} class="pd-audsheet__gic" />
        <span>{heading}</span>
        {kind === 'output' && vol ? (
          <span class="pd-audsheet__vol">
            <DitherLevel level={vol.level} muted={vol.muted} />
            <span>{vol.muted ? t('Muted') : vol.level + '%'}</span>
          </span>
        ) : null}
      </div>
      {list.length === 0 ? (
        <div class="pd-audsheet__empty">{t('No devices')}</div>
      ) : (
        <div class="pd-audsheet__items">
          {list.map((d) => {
            const key = kind + ':' + d.id
            const busy = busyId === key
            const tr = transportText(d.transport)
            return (
              <button
                key={key}
                type="button"
                class={'pd-audsheet__row' + (d.isDefault ? ' pd-audsheet__row--on' : '') + (busy ? ' pd-audsheet__row--busy' : '')}
                onClick={() => pick(kind, d.id)}
              >
                <span class={'pd-aud__dot' + (d.isDefault ? ' pd-aud__dot--on' : '')} aria-hidden="true" />
                <span class="pd-audsheet__ic">
                  <Icon name={deviceIcon(d, kind)} size={18} />
                </span>
                <span class="pd-audsheet__meta">
                  <span class="pd-audsheet__name">{d.name}</span>
                  {tr ? <span class="pd-audsheet__tr">{tr}</span> : null}
                </span>
                {d.isDefault ? (
                  <span class="pd-audsheet__chk">
                    <Icon name="check" size={16} />
                  </span>
                ) : null}
              </button>
            )
          })}
        </div>
      )}
    </div>
  )

  return (
    <div
      class="pd-modal pd-modal--audio"
      data-no-swipe="1"
      role="dialog"
      aria-label={t('Audio devices')}
      onClick={(e) => {
        if (e.target === e.currentTarget) props.onClose()
      }}
    >
      <div class="pd-modal__panel pd-audsheet" data-no-swipe="1">
        <div class="pd-audsheet__head">
          <Icon name="headphones" size={18} class="pd-audsheet__hic" />
          <b>{t('Audio devices')}</b>
          <span class="pd-aud__spacer" />
          <button type="button" class="pd-iconbtn" aria-label={t('Close')} onClick={props.onClose}>
            <Icon name="x" size={18} />
          </button>
        </div>
        <div class="pd-audsheet__body" data-no-swipe="1">
          {show !== 'input' ? renderGroup('output', outputs, t('Output')) : null}
          {show !== 'output' ? renderGroup('input', inputs, t('Microphone')) : null}
        </div>
      </div>
    </div>
  )
}
