// Line icons on a 24 px grid, stroke 1.75, round caps (control-style section 6).
const paths = {
  undo: 'M9 7 4 12l5 5M4 12h10a6 6 0 0 1 6 6',
  redo: 'm15 7 5 5-5 5M20 12H10a6 6 0 0 0-6 6',
  download: 'M12 4v11m-5-4 5 5 5-5M5 20h14',
  plus: 'M12 5v14M5 12h14',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  theme: 'M12 3a9 9 0 1 0 0 18zM12 3a9 9 0 0 1 0 18',
  settings: 'M4 7h9m5 0h2M4 17h3m5 0h8M15.5 4.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5M9.5 14.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5',
  close: 'M6 6l12 12M18 6 6 18',
  down: 'm7 10 5 5 5-5',
  check: 'm5 13 4 4L19 7',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  alert: 'M12 4 2.5 20h19zM12 10v4m0 3v.01',
  dot: 'M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6',
}
export type IconName = keyof typeof paths

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg class="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d={paths[name]} />
    </svg>
  )
}
