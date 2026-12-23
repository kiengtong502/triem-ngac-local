export default function BrandMark({ className = 'brand-mark' }: { className?: string }): React.JSX.Element {
  return (
    <svg
      className={className}
      viewBox="0 0 256 256"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
    >
      <path
        fillRule="evenodd"
        d="M68 24H140L216 100V204A28 28 0 0 1 188 232H68A28 28 0 0 1 40 204V52A28 28 0 0 1 68 24Z M74 140L98 116L118 136L164 90L188 114L118 184Z"
      />
      <path d="M168 24H192A24 24 0 0 1 216 48V72Z" />
    </svg>
  );
}
