export interface MenuItem {
  name: string;
  type: string;
  order: number;
  price: string;
  price_numeric: number;
  is_recommended: boolean;
  tariff?: {
    from: string; // inclusive Seoul calendar dates (YYYY-MM-DD)
    until?: string;
    sourceUrl: string;
  };
}

export type MenuItems = MenuItem[];
