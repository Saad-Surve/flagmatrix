// Crave's catalogue. Item 0 is the one the FlagMatrix checkout flow adds to the cart.
//
// Food photography downloaded locally into public/images/ (no hotlinking), from Unsplash
// under the Unsplash License:
// - metro-burger.jpg: Photo by amirali mirhashemian (Unsplash ID: sc5sTPMrVfk)
// - truffle-fries.jpg: Photo by Mitchell Luo (Unsplash ID: ChXHveqrb28)
// - paneer-bowl.jpg: Photo by Andy Hay (Unsplash ID: ZN-TT10kf4o)
// - margherita.jpg: Photo by Aurélien Lemasson-Théobald (Unsplash ID: x00CzBt4Dfk)
// - mango-fizz.jpg: Photo by Clovis Wood (Unsplash ID: FT1PJqW0qtE)
// - ramen.jpg: Photo by ikhsan baihaqi (Unsplash ID: RwAXb8Hv_sU)
// - churros.jpg: Photo by Foodie Flavours (Unsplash ID: d8R6skOYHUU)
// - cold-brew.jpg: Photo by Demi DeHerrera (Unsplash ID: L-sm1B4L1Ns)
export const MENU = [
  {
    id: "metro-burger",
    name: "Metro Smash Burger",
    description: "Double smash patty, aged cheddar, house dill pickles, toasted brioche, and smoky metro sauce.",
    price: 249,
    category: "Bestseller",
    dietary: "non-veg",
    prepMins: 12,
    tag: "Kitchen favourite",
    image: "/static/images/metro-burger.jpg",
  },
  {
    id: "truffle-fries",
    name: "Truffle Parmesan Fries",
    description: "Crisp shoestring potatoes tossed in white truffle oil, aged parmesan snow, and roasted garlic aioli.",
    price: 149,
    category: "Sides",
    dietary: "veg",
    prepMins: 8,
    tag: "Crisp & warm",
    image: "/static/images/truffle-fries.jpg",
  },
  {
    id: "paneer-bowl",
    name: "Smoked Paneer Bowl",
    description: "Charred tandoori paneer, slow-simmered makhani gravy, steamed basmati rice, and fresh coriander.",
    price: 229,
    category: "Bowls",
    dietary: "veg",
    prepMins: 14,
    tag: "High protein",
    image: "/static/images/paneer-bowl.jpg",
  },
  {
    id: "margherita",
    name: "Wood-fired Margherita",
    description: "48-hour sourdough crust, San Marzano tomato passata, buffalo mozzarella, and torn sweet basil.",
    price: 319,
    category: "Pizza",
    dietary: "veg",
    prepMins: 15,
    tag: "48h dough",
    image: "/static/images/margherita.jpg",
  },
  {
    id: "mango-fizz",
    name: "Alphonso Mango Fizz",
    description: "Ratnagiri Alphonso purée shaken with Gondhoraj lime, crushed mint, and sparkling spring water.",
    price: 99,
    category: "Drinks",
    dietary: "veg",
    prepMins: 4,
    tag: "Seasonal",
    image: "/static/images/mango-fizz.jpg",
  },
  {
    id: "ramen",
    name: "Miso Chilli Ramen",
    description: "10-hour tare broth, house chilli crisp, soft-set egg, charred scallions, and springy wheat noodles.",
    price: 279,
    category: "Bowls",
    dietary: "non-veg",
    prepMins: 14,
    tag: "Spicy",
    image: "/static/images/ramen.jpg",
  },
  {
    id: "churros",
    name: "Cardamom Churros",
    description: "Crisp fluted pastry rolled in green-cardamom sugar with warm 70% dark chocolate ganache.",
    price: 129,
    category: "Dessert",
    dietary: "veg",
    prepMins: 9,
    tag: "Served warm",
    image: "/static/images/churros.jpg",
  },
  {
    id: "cold-brew",
    name: "Jaggery Cold Brew",
    description: "12-hour Chikmagalur single-estate cold brew layered with palm jaggery syrup and oat milk.",
    price: 119,
    category: "Drinks",
    dietary: "veg",
    prepMins: 3,
    tag: "12h steep",
    image: "/static/images/cold-brew.jpg",
  },
];
