// YouMagine's categories as its design pages name them: the RC categories, each a page of its own
// (`/categories/<slug>`), and under each the subcategories of its type groups -- vehicle type and part for cars, type
// and part for planes and boats, subject for scale models. A design's page names its category in words and links each
// subcategory it's in by name (`/categories/cars?subcategories[]=Buggy`), so they're matched by those. Its other groups
// (brand, scale, size, theme) say what a design fits rather than what it is, and its general categories (Spare Parts
// to Other) are never named on a design's page, so neither is here. The ids are the site's, from what its upload form
// reads (`/premium_categories/<id>/subcategories`); where a category's groups repeat a name, the first is kept.

export type YoumagineSiteCategory = { id: number; name: string; parent: number | null; slug?: string };

export const YOUMAGINE_SITE_CATEGORIES: readonly YoumagineSiteCategory[] = [
  { id: 1, name: "RC Cars", parent: null, slug: "cars" },
  { id: 21, name: "Trail Truck / Crawler", parent: 1 },
  { id: 110, name: "Crawler", parent: 1 },
  { id: 111, name: "Short Course", parent: 1 },
  { id: 26, name: "Construction", parent: 1 },
  { id: 23, name: "On-Road / Drift", parent: 1 },
  { id: 71, name: "Buggy", parent: 1 },
  { id: 22, name: "Monster Truck", parent: 1 },
  { id: 108, name: "Truck", parent: 1 },
  { id: 27, name: "Snow vehicle", parent: 1 },
  { id: 72, name: "Rally", parent: 1 },
  { id: 28, name: "Military", parent: 1 },
  { id: 29, name: "Trailers", parent: 1 },
  { id: 25, name: "Heavy Hauler", parent: 1 },
  { id: 109, name: "Drift", parent: 1 },
  { id: 24, name: "Drag Racing", parent: 1 },
  { id: 95, name: "Motorcycle", parent: 1 },
  { id: 81, name: "HotWheels / Slot cars", parent: 1 },
  { id: 157, name: "Tractors", parent: 1 },
  { id: 30, name: "Other", parent: 1 },
  { id: 33, name: "Exterior", parent: 1 },
  { id: 32, name: "Full bodies", parent: 1 },
  { id: 31, name: "Chassis & drivetrain", parent: 1 },
  { id: 34, name: "Interior", parent: 1 },
  { id: 101, name: "Tools & accessories", parent: 1 },
  { id: 70, name: "Wheels", parent: 1 },
  { id: 36, name: "Diorama", parent: 1 },
  { id: 35, name: "Garages", parent: 1 },
  { id: 37, name: "Obstacles", parent: 1 },
  { id: 2, name: "RC Planes", parent: null, slug: "planes" },
  { id: 55, name: "Biplanes", parent: 2 },
  { id: 56, name: "Float Planes", parent: 2 },
  { id: 61, name: "FPV", parent: 2 },
  { id: 60, name: "Free Flight", parent: 2 },
  { id: 53, name: "Jets", parent: 2 },
  { id: 57, name: "Multi-Engine", parent: 2 },
  { id: 58, name: "Sailplanes", parent: 2 },
  { id: 52, name: "Scale Civilian", parent: 2 },
  { id: 51, name: "Scale Military", parent: 2 },
  { id: 54, name: "Sport", parent: 2 },
  { id: 59, name: "STOL", parent: 2 },
  { id: 50, name: "Trainer", parent: 2 },
  { id: 125, name: "FPV Wing", parent: 2 },
  { id: 123, name: "Glider", parent: 2 },
  { id: 124, name: "Warbird", parent: 2 },
  { id: 131, name: "Accessories", parent: 2 },
  { id: 128, name: "Control Surfaces", parent: 2 },
  { id: 126, name: "Fuselage", parent: 2 },
  { id: 129, name: "Landing Gear", parent: 2 },
  { id: 130, name: "Motor Mount", parent: 2 },
  { id: 127, name: "Wing", parent: 2 },
  { id: 3, name: "RC Boats", parent: null, slug: "boats" },
  { id: 68, name: "Jet boats", parent: 3 },
  { id: 66, name: "Sail boats", parent: 3 },
  { id: 67, name: "Scale boats", parent: 3 },
  { id: 69, name: "Speed boats", parent: 3 },
  { id: 114, name: "Catamaran", parent: 3 },
  { id: 113, name: "Sailboat", parent: 3 },
  { id: 112, name: "Speedboat", parent: 3 },
  { id: 115, name: "Tugboat", parent: 3 },
  { id: 120, name: "Accessories", parent: 3 },
  { id: 117, name: "Deck", parent: 3 },
  { id: 119, name: "Electronics Mount", parent: 3 },
  { id: 116, name: "Hull", parent: 3 },
  { id: 118, name: "Propeller & Drive", parent: 3 },
  { id: 11, name: "Scale models", parent: null, slug: "scale-models" },
  { id: 208, name: "Rail", parent: 11 },
  { id: 209, name: "Road", parent: 11 },
  { id: 210, name: "Air", parent: 11 },
  { id: 211, name: "Water", parent: 11 },
  { id: 212, name: "Space", parent: 11 },
  { id: 213, name: "Buildings and scenery", parent: 11 },
  { id: 214, name: "People and animals", parent: 11 },
  { id: 215, name: "Objects", parent: 11 },
];

/** The general categories its upload form offers every designer (the RC ones are its store's), with the types each has
 *  and the group those are sent under. The ids and types are the site's (`/premium_categories/<id>/subcategories`), which
 *  names no category there, so these names say what its types are. */
export const YOUMAGINE_GENERAL_CATEGORIES: readonly {
  id: number;
  name: string;
  group: number | null;
  types: readonly { id: number; name: string }[];
}[] = [
  {
    id: 4,
    name: "Spare Parts",
    group: 13,
    types: [
      { id: 132, name: "Auto" },
      { id: 133, name: "Kitchenware" },
      { id: 134, name: "Plumbing" },
      { id: 135, name: "Other" },
    ],
  },
  {
    id: 5,
    name: "Figures",
    group: 14,
    types: [
      { id: 136, name: "Characters" },
      { id: 137, name: "Animals" },
      { id: 138, name: "Tabletop Gaming" },
      { id: 139, name: "Statues" },
    ],
  },
  {
    id: 6,
    name: "Home",
    group: 15,
    types: [
      { id: 140, name: "Decor" },
      { id: 141, name: "Storage & Organization" },
      { id: 142, name: "Kitchen" },
      { id: 143, name: "Garden" },
      { id: 144, name: "Furniture" },
    ],
  },
  {
    id: 7,
    name: "Tools",
    group: 16,
    types: [
      { id: 145, name: "Hand Tools" },
      { id: 146, name: "Jigs & Fixtures" },
      { id: 147, name: "Enclosures" },
      { id: 148, name: "Adapters & Mounts" },
    ],
  },
  {
    id: 8,
    name: "Art",
    group: 17,
    types: [
      { id: 149, name: "Sculptures" },
      { id: 150, name: "Vases" },
      { id: 151, name: "Wall Art" },
      { id: 152, name: "Abstract" },
    ],
  },
  {
    id: 9,
    name: "Education",
    group: 18,
    types: [
      { id: 153, name: "STEM" },
      { id: 154, name: "Anatomy" },
      { id: 155, name: "Geography" },
      { id: 156, name: "Mechanical" },
    ],
  },
  { id: 10, name: "Other", group: null, types: [] },
];
