// PROTOTYPE (#77): filled pictograms drawn on a 24-unit grid, no third-party files.
const paths: Record<string, string> = {
  "frying pan": `<path d="M1 9H16V11Q16 17 11 17H6Q1 17 1 11Z"/><path d="M16 9.5L23 7.5V9.5L16 11.5Z"/>`,
  pot: `<path d="M3 7H21V9H20V18Q20 21 17 21H7Q4 21 4 18V9H3Z"/><path d="M1 10H4V12H1ZM20 10H23V12H20Z"/>`,
  "small pot": `<path d="M1 8H15V10H14V17Q14 20 11 20H5Q2 20 2 17V10H1Z"/><path d="M15 9.5H23V11.5H15Z"/>`,
  "rice cooker": `<path fill-rule="evenodd" d="M3 11Q3 6 12 6Q21 6 21 11V19Q21 21 19 21H5Q3 21 3 19ZM9 15H15V18H9ZM3 11H21V12H3Z"/><path d="M9 3H15V5H9Z"/>`,
  grater: `<path fill-rule="evenodd" d="M7 6H17L19 22H5ZM9 9H11V10H9ZM13 9H15V10H13ZM9 12.5H11V13.5H9ZM13 12.5H15V13.5H13ZM8.5 16H10.5V17H8.5ZM13.5 16H15.5V17H13.5Z"/><path fill-rule="evenodd" d="M9 1H15V6H9ZM11 3V6H13V3Z"/>`,
  lid: `<path d="M2 17H22V19H2Z"/><path d="M3 17Q12 3 21 17Z"/><circle cx="12" cy="8" r="2.2"/>`,
  "wooden spatula": `<g transform="rotate(45 12 12)"><rect x="8.5" y="0" width="7" height="8" rx="2"/><rect x="11" y="7" width="2" height="17" rx="1"/></g>`,
};

export const pictogramNames = Object.keys(paths);

export function pictogram(name: string, sizePx: number) {
  return `<svg width="${sizePx}" height="${sizePx}" viewBox="0 0 24 24" shape-rendering="crispEdges" fill="#000">${paths[name] ?? ""}</svg>`;
}

export const equipmentName = (kind: string) => kind.replace("-", " ");
