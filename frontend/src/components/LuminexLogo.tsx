export function LuminexLogo({ size = 36 }: { size?: number }) {
  return <span className="luminex-logo">
    <img src="/luminex-mark.svg" width={size} height={size} alt="" />
    <span className="luminex-wordmark">Luminex</span>
  </span>;
}
