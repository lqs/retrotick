/** Left, top, right, bottom */
export type Box = [number, number, number, number];

export function intersect(a: Box, b: Box): Box {
  return [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
}

/** The boxes as a CSS clip-path */
export const boxesPath = (boxes: Box[]): string =>
  `path('${boxes.map(([l, t, r, b]) => `M${l} ${t}H${r}V${b}H${l}Z`).join('') || 'M0 0Z'}')`;

export const isEmpty = (box: Box): boolean => box[0] >= box[2] || box[1] >= box[3];

/** What is left of some boxes that do not overlap after another one is cut out of them */
export function subtract(boxes: Box[], hole: Box): Box[] {
  return boxes.flatMap(box => {
    const cut = intersect(box, hole);
    if (isEmpty(cut)) return [box];
    const parts: Box[] = [
      [box[0], box[1], box[2], cut[1]], [box[0], cut[1], cut[0], cut[3]],
      [cut[2], cut[1], box[2], cut[3]], [box[0], cut[3], box[2], box[3]],
    ];
    return parts.filter(part => !isEmpty(part));
  });
}
