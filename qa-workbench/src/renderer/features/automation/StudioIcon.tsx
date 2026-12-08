const paths = {
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0z M15 15l6 6",
  plus: "M12 5v14 M5 12h14",
  copy: "M8 7h12v14H8z M5 17H3V3h12v2",
  check: "m4 12 5 5L20 6",
  phone: "M7 2h10v20H7z M11 18h2",
  manual: "M4 3h15v18H4z M7 8h9 M7 12h7 M7 16h5",
  more: "M4 12h1 M11 12h1 M18 12h1",
  device: "M3 4h18v13H3z M12 17v3 M8 21h8",
  work: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
  library: "m3 8 9-5 9 5-9 5z M3 12l9 5 9-5 M3 16l9 5 9-5",
  history: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z M12 7v6l4 2",
  environment: "M3 5h18v14H3z M3 9h18 M6 7h1",
  materials: "M3 6h7l2 2h9v12H3z",
};
export function StudioIcon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      className="studio-icon"
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.65"
      strokeLinejoin="round"
      strokeLinecap="round"
    >
      <path d={paths[name]} />
    </svg>
  );
}
