import { expect, test } from 'bun:test';
import { readReceipt } from '@stellar-whatsapp/nearby';
import type { Piece } from '../../modules/receipt-text';
import { rowsOf } from './rows';

type Seen = readonly [text: string, x0: number, y0: number, x1: number, y1: number, height: number];

/** What Apple Vision returned for photos of printed bills. */
const PHOTOS: Readonly<Record<string, readonly Seen[]>> = {
  'held almost straight': [
    ['MANGO & MINT', 211, 244, 611, 244, 94],
    ['48 Garden Row, Austin', 230, 323, 595, 306, 38],
    ['Dine in', 354, 352, 480, 350, 31],
    ['12/20/2026', 134, 465, 329, 465, 34],
    ['Order #4172', 140, 512, 335, 512, 29],
    ['19:36', 613, 446, 712, 446, 34],
    ['Table 9', 588, 494, 716, 494, 29],
    ['Grilled salmon', 150, 626, 423, 613, 33],
    ['Truffle pasta', 155, 686, 410, 680, 34],
    ['Mango salad', 157, 752, 375, 740, 33],
    ['Mint lemonade x3', 157, 810, 473, 795, 35],
    ['21.00', 626, 605, 727, 605, 34],
    ['18.50', 632, 667, 733, 663, 35],
    ['12.00', 636, 726, 737, 726, 34],
    ['13.50', 638, 788, 739, 788, 36],
    ['Subtotal', 159, 917, 306, 917, 30],
    ['Tax 8%', 161, 967, 277, 966, 30],
    ['TOTAL', 161, 1038, 310, 1031, 41],
    ['65.00', 648, 901, 743, 897, 33],
    ['5.20', 669, 948, 746, 945, 33],
    ['70.20', 598, 1020, 746, 1020, 50],
    ['Card **** 3068', 167, 1157, 425, 1144, 30],
    ['Auth 551904', 171, 1199, 375, 1199, 29],
    ['70.20', 661, 1136, 756, 1134, 33],
    ['Enjoy your evening!', 293, 1301, 658, 1283, 36],
  ],
  'another bill': [
    ['LA ESQUINA', 154, 204, 338, 191, 30],
    ['Av. Amazonas 210, Quito', 159, 289, 574, 259, 37],
    ['28/12/2026', 165, 364, 349, 349, 31],
    ['2 Ceviche', 176, 523, 340, 513, 27],
    ['Locro de papa', 183, 600, 416, 592, 28],
    ['3 Cerveza', 187, 681, 351, 675, 25],
    ['Subtotal', 200, 843, 344, 832, 28],
    ['IVA 15%', 204, 920, 336, 912, 28],
    ['Servicio 10%', 209, 1000, 432, 985, 31],
    ['TOTAL USD', 215, 1081, 380, 1069, 28],
    ['21:14', 673, 328, 768, 320, 29],
    ['19.00', 686, 484, 776, 484, 30],
    ['6.50', 708, 564, 782, 564, 33],
    ['10.50', 697, 645, 786, 645, 30],
    ['36.00', 706, 803, 800, 803, 33],
    ['5.40', 730, 884, 806, 884, 33],
    ['3.60', 736, 964, 810, 964, 30],
    ['45.00', 723, 1043, 815, 1043, 33],
  ],
  'turned to the other side': [
    ['MANGO & MINT', 402, 377, 798, 407, 85],
    ['48 Garden Row, Austin', 407, 433, 767, 490, 38],
    ['Dine in', 519, 485, 647, 508, 35],
    ['12/20/2026', 283, 554, 478, 582, 35],
    ['Order #4172', 278, 600, 473, 633, 33],
    ['Grilled salmon', 264, 709, 538, 755, 36],
    ['Truffle pasta', 255, 768, 511, 816, 37],
    ['Mango salad', 244, 834, 462, 868, 35],
    ['Mint lemonade x3', 233, 889, 548, 944, 36],
    ['19:36', 755, 630, 855, 648, 34],
    ['Table 9', 722, 673, 850, 696, 34],
    ['Subtotal', 212, 1001, 358, 1026, 31],
    ['Tax 8%', 204, 1048, 321, 1067, 32],
    ['TOTAL', 189, 1114, 340, 1141, 44],
    ['21.00', 734, 792, 837, 806, 37],
    ['18.50', 727, 854, 832, 866, 40],
    ['12.00', 717, 913, 822, 926, 38],
    ['13.50', 707, 973, 812, 986, 37],
    ['65.00', 696, 1089, 791, 1089, 38],
    ['5.2₴', 706, 1138, 784, 1138, 40],
    ['70.20', 619, 1190, 772, 1217, 54],
    ['70.20', 657, 1317, 755, 1330, 37],
    ['Card **** 3068', 172, 1234, 427, 1276, 30],
    ['Auth 551904', 165, 1281, 371, 1311, 32],
    ['Enjoy your evening!', 262, 1398, 627, 1457, 41],
  ],
  'turned to one side': [
    ['MANGO & MINT', 204, 438, 602, 377, 97],
    ['48 Garden Row, Austin', 241, 523, 594, 429, 38],
    ['Dine in', 368, 529, 491, 495, 31],
    ['12/20/2026', 179, 682, 370, 636, 36],
    ['Order #4172', 193, 730, 386, 680, 33],
    ['Grilled salmon', 224, 834, 495, 765, 36],
    ['Truffle pasta', 240, 892, 494, 834, 38],
    ['Mango salad', 257, 957, 471, 900, 36],
    ['Mint lemonade x3', 269, 1012, 580, 934, 36],
    ['19:36', 640, 564, 740, 537, 35],
    ['Table 9', 626, 617, 755, 585, 35],
    ['Subtotal', 296, 1123, 441, 1084, 32],
    ['Tax 8%', 306, 1167, 424, 1137, 36],
    ['TOTAL', 320, 1236, 469, 1197, 45],
    ['21.00', 687, 719, 789, 692, 40],
    ['18.50', 704, 774, 808, 751, 40],
    ['12.00', 720, 835, 824, 811, 40],
    ['13.50', 735, 894, 839, 868, 40],
    ['65.00', 770, 1001, 866, 975, 37],
    ['5.20', 798, 1043, 879, 1023, 38],
    ['70.20', 744, 1131, 894, 1091, 56],
    ['70.20', 830, 1229, 927, 1204, 38],
    ['Card **** 3068', 352, 1352, 607, 1285, 30],
    ['Auth 551904', 365, 1396, 568, 1342, 33],
    ['Enjoy your evening!', 504, 1465, 859, 1373, 36],
  ],
  'a large photo': [
    ['MANGO & MINT', 372, 436, 1090, 431, 182],
    ['48 Garden Row, Austin', 409, 575, 1058, 544, 67],
    ['Dine in', 628, 626, 853, 623, 54],
    ['12/20/2026', 238, 828, 585, 828, 64],
    ['Order #4172', 248, 910, 596, 910, 52],
    ['19:36', 1094, 793, 1265, 792, 60],
    ['Table 9', 1049, 879, 1273, 878, 52],
    ['Grilled salmon', 267, 1113, 752, 1091, 56],
    ['Truffle pasta', 275, 1218, 729, 1211, 59],
    ['Mango salad', 278, 1336, 667, 1315, 59],
    ['Mint lemonade x3', 279, 1444, 842, 1414, 63],
    ['21.00', 1112, 1076, 1292, 1076, 61],
    ['18.50', 1123, 1190, 1304, 1178, 60],
    ['12.00', 1130, 1294, 1311, 1294, 63],
    ['13.50', 1135, 1401, 1314, 1401, 63],
    ['Subtotal', 282, 1631, 544, 1631, 53],
    ['Tax 8%', 286, 1719, 492, 1717, 53],
    ['TOTAL', 286, 1838, 551, 1838, 72],
    ['65.00', 1153, 1603, 1322, 1594, 57],
    ['5.20', 1190, 1688, 1326, 1678, 57],
    ['70.20', 1064, 1813, 1326, 1813, 89],
    ['Card **** 3068', 297, 2058, 756, 2037, 51],
    ['Auth 551904', 304, 2132, 667, 2132, 52],
    ['70.20', 1175, 2018, 1344, 2018, 58],
    ['Enjoy your evening!', 520, 2313, 1166, 2280, 64],
  ],
};
const TOTALS: Readonly<Record<string, readonly number[]>> = {
  'another bill': [1_900, 650, 1_050],
};
const DINNER = [2_100, 1_850, 1_200, 1_350];

const pieces = (seen: readonly Seen[]) =>
  seen.map(([text, x0, y0, x1, y1, height]): Piece => ({ text, x0, y0, x1, y1, height }));

/** The same photo with the page turned by so many degrees around its corner. */
const turned = (seen: readonly Piece[], degrees: number) => {
  const [cos, sin] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
  return seen.map((piece) => ({
    ...piece,
    x0: piece.x0 * cos - piece.y0 * sin,
    y0: piece.x0 * sin + piece.y0 * cos,
    x1: piece.x1 * cos - piece.y1 * sin,
    y1: piece.x1 * sin + piece.y1 * cos,
  }));
};
const amounts = (seen: readonly Piece[]) => {
  const reading = readReceipt(rowsOf(seen).join('\n'));
  return reading?.balanced ? reading.items.map(({ cents }) => cents) : null;
};

test.each(Object.entries(PHOTOS))('every price stays with its name, %s', (photo, seen) => {
  const right = TOTALS[photo] ?? DINNER;
  for (let degrees = -20; degrees <= 20; degrees += 1)
    expect(amounts(turned(pieces(seen), degrees)), `turned ${degrees} degrees`).toEqual([...right]);
});

test('the order in which the pieces were found does not matter', () => {
  const seen = pieces(PHOTOS['turned to one side']!);
  expect(rowsOf([...seen].reverse())).toEqual(rowsOf(seen));
});

test('a photo without print has no rows', () => expect(rowsOf([])).toEqual([]));
