// The pixel "sift" wordmark, drawn on the same 20-unit grid as the heyife
// mark. The orange dot on the i is the one accent.
export function SiftMark({ height = 28 }: { height?: number }) {
  return (
    <svg
      className="sift-mark"
      viewBox="80 80 300 140"
      role="img"
      aria-label="Sift"
      shapeRendering="crispEdges"
      style={{ height, width: "auto", display: "block" }}
    >
      <g fill="#ecebe6">
        <rect x="100" y="120" width="60" height="20" />
        <rect x="80" y="140" width="20" height="20" />
        <rect x="100" y="160" width="40" height="20" />
        <rect x="140" y="180" width="20" height="20" />
        <rect x="80" y="200" width="60" height="20" />
        <rect x="180" y="120" width="20" height="100" />
        <rect x="260" y="80" width="40" height="20" />
        <rect x="240" y="100" width="20" height="20" />
        <rect x="220" y="120" width="80" height="20" />
        <rect x="240" y="140" width="20" height="80" />
        <rect x="340" y="100" width="20" height="20" />
        <rect x="320" y="120" width="60" height="20" />
        <rect x="340" y="140" width="20" height="60" />
        <rect x="340" y="200" width="40" height="20" />
      </g>
      <rect x="180" y="80" width="20" height="20" fill="#ff7a45" />
    </svg>
  );
}
