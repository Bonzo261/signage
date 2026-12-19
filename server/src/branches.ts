/**
 * Startsjablonen per branche: een complete set dia's met huisstijl (kleuren, lettertypen,
 * opmaak) en voorbeeldinhoud. Je kiest er een bij het aanmaken van een organisatie; een
 * bestaande organisatie kan een sjabloon later als extra presentatie toevoegen.
 *
 * De dia's staan uit tot de eigenaar de voorbeeldtekst heeft nagekeken. In teksten wordt
 * {naam} vervangen door de naam van de organisatie. Horeca-sjablonen vullen ook de menukaart;
 * de menudia's verwijzen naar categorieën op naam.
 */
import type { PoolClient } from "pg";
import type { Db } from "./db.js";

type BranchSlide = {
  label: string;
  template: string;
  fields: Record<string, string>;
  /** Alleen voor menudia's: namen van de categorieën op deze dia (leeg = hele menukaart). */
  menu?: string[];
  duration_s?: number;
  /** Alleen tussen deze tijden tonen, bijvoorbeeld de lunchkaart. */
  time?: [string, string];
};

type BranchMenuCategory = {
  name: string;
  note?: string;
  /** Koppen boven de prijzen als producten meerdere prijzen hebben, bijvoorbeeld Klein / Groot. */
  labels?: string[];
  /** Naam, prijs(zen) in euro's, en eventueel omschrijving en label ("Vega", "Nieuw"). */
  items: Array<[name: string, prices: number[], description?: string, badge?: string]>;
};

export type Branch = {
  id: string;
  label: string;
  description: string;
  presentation: string;
  duration_s: number;
  brand: { primary: string; accent: string; font_heading: string; font_body: string; style: Record<string, string> };
  menu?: BranchMenuCategory[];
  slides: BranchSlide[];
};

const lines = (...l: string[]) => l.join("\n");

export const BRANCHES: Branch[] = [
  {
    id: "algemeen",
    label: "Algemeen",
    description: "Vier eenvoudige dia's: welkom, openingstijden, over ons en contact.",
    presentation: "Hoofdscherm",
    duration_s: 10,
    brand: { primary: "#0b5fa5", accent: "#f5b301", font_heading: "inter", font_body: "inter", style: {} },
    slides: [
      { label: "Welkom", template: "mededeling", fields: { headline: "Welkom bij {naam}", subline: "Fijn dat je er bent" } },
      { label: "Over ons", template: "info", fields: { title: "Over {naam}", body: "Vertel hier in een paar zinnen wie jullie zijn en wat bezoekers moeten weten.\nEen witregel begint een nieuwe alinea." } },
      {
        label: "Openingstijden",
        template: "lijst",
        fields: { title: "Openingstijden", lines: lines("Maandag t/m vrijdag | 9:00 - 17:30", "Zaterdag | 10:00 - 16:00", "Zondag | Gesloten") },
      },
      {
        label: "Contact",
        template: "lijst",
        fields: { title: "Contact", lines: lines("Telefoon | 012 - 345 67 89", "E-mail | info@voorbeeld.nl", "Website | www.voorbeeld.nl") },
      },
    ],
  },
  {
    id: "zwemschool",
    label: "Zwemschool",
    description: "Lestijden, vrijzwemmen, diplomazwemmen, huisregels, betalen en vakanties.",
    presentation: "Hoofdscherm",
    duration_s: 12,
    brand: { primary: "#0a6ebd", accent: "#7fd3f5", font_heading: "nunito", font_body: "nunito", style: { frame_corners: "rond" } },
    slides: [
      { label: "Welkom", template: "mededeling", fields: { headline: "Welkom bij {naam}", subline: "Veilig leren zwemmen, met persoonlijke aandacht", bg: "verloop", bg_color: "#0a6ebd", bg_color2: "#46b5e8", bg_direction: "diagonaal" } },
      {
        label: "Zwemles",
        template: "info",
        fields: {
          title: "Zwemles voor het Zwem ABC",
          body: "Je kind zwemt in een kleine groep, steeds bij dezelfde instructeur.\nKies één keer per week 45 minuten, of twee keer per week 30 minuten.\nKijken mag: ouders zitten op de tribune.",
        },
      },
      {
        label: "Lestijden",
        template: "lijst",
        fields: { title: "Lestijden", lines: lines("Maandag | 15:30 - 18:00", "Woensdag | 13:00 - 17:30", "Vrijdag | 15:30 - 18:00", "Zaterdag | 8:30 - 12:00") },
      },
      {
        label: "Vrijzwemmen",
        template: "lijst",
        fields: {
          title: "Vrijzwemmen en aquajoggen",
          lines: lines("Maandag | Vrijzwemmen 8:30 - 9:30", "Dinsdag | Aquajoggen 9:30 - 10:30", "Vrijdag | Vrijzwemmen 8:30 - 9:30"),
          footnote: "Losse kaart € 4,50 · 10-badenkaart € 40,00",
        },
      },
      {
        label: "Diplomazwemmen",
        template: "lijst",
        fields: { title: "Diplomazwemmen", lines: lines("Datum | A-diploma", "Datum | B-diploma", "Datum | C-diploma"), footnote: "Toegangskaarten zijn verkrijgbaar bij de balie." },
      },
      {
        label: "Huisregels",
        template: "lijst",
        fields: { title: "Huisregels", lines: lines("Eerst douchen, dan zwemmen", "Niet rennen op de badrand", "Ouders kijken vanaf de tribune", "Zwemkleding verplicht, geen zwemluiers in het grote bad") },
      },
      { label: "Betalen", template: "info", fields: { title: "Betalen", body: "Het lesgeld betaal je per maand via automatische incasso.\nVragen over betalen? Loop even langs de balie." } },
      {
        label: "Vakanties",
        template: "lijst",
        fields: { title: "Vakanties: geen les", lines: lines("Kerstvakantie | datum t/m datum", "Voorjaarsvakantie | datum t/m datum", "Meivakantie | datum t/m datum", "Zomervakantie | datum t/m datum") },
      },
    ],
  },
  {
    id: "friettent",
    label: "Friettent of cafetaria",
    description: "Menuborden voor boven de toonbank met friet, snacks, burgers, sauzen en drinken, plus een actie en openingstijden.",
    presentation: "Menubord",
    duration_s: 15,
    brand: {
      primary: "#c62828",
      accent: "#ffc107",
      font_heading: "oswald",
      font_body: "roboto",
      style: { bg: "kleur", bg_color: "#1d1a18", frame_corners: "recht", side_bar: "nee" },
    },
    menu: [
      {
        name: "Friet",
        labels: ["Klein", "Middel", "Groot"],
        items: [
          ["Friet", [2.75, 3.5, 4.25]],
          ["Friet met mayonaise", [3.35, 4.1, 4.85]],
          ["Friet speciaal", [3.6, 4.35, 5.1], "Mayonaise, curry en uitjes"],
          ["Friet oorlog", [3.75, 4.5, 5.25], "Mayonaise, pindasaus en uitjes"],
        ],
      },
      {
        name: "Snacks",
        items: [
          ["Frikandel", [2.2]],
          ["Frikandel speciaal", [2.9]],
          ["Kroket", [2.4]],
          ["Kaassoufflé", [2.5], "", "Vega"],
          ["Bamischijf", [2.4]],
          ["Kipcorn", [2.8]],
          ["Vegetarische kroket", [2.6], "", "Vega"],
          ["Bitterballen (8 stuks)", [4.5]],
        ],
      },
      {
        name: "Burgers en broodjes",
        items: [
          ["Hamburger", [4.5]],
          ["Cheeseburger", [5.0]],
          ["Broodje kroket", [3.5]],
          ["Broodje frikandel", [3.5]],
          ["Kapsalon", [9.5], "Friet, shoarma, kaas en salade", "Populair"],
        ],
      },
      {
        name: "Sauzen",
        items: [
          ["Mayonaise", [0.6]],
          ["Ketchup", [0.6]],
          ["Curry", [0.6]],
          ["Pindasaus", [0.9]],
          ["Knoflooksaus", [0.9]],
          ["Joppiesaus", [0.9]],
        ],
      },
      {
        name: "Drinken",
        items: [
          ["Frisdrank (blikje)", [2.25]],
          ["Water (flesje)", [2.0]],
          ["Koffie of thee", [2.2]],
        ],
      },
    ],
    slides: [
      { label: "Menubord friet en snacks", template: "menu", menu: ["Friet", "Snacks"], fields: { title: "", show_desc: "ja", euro: "nee" } },
      { label: "Menubord burgers, sauzen en drinken", template: "menu", menu: ["Burgers en broodjes", "Sauzen", "Drinken"], fields: { title: "", show_desc: "ja", euro: "nee" } },
      { label: "Actie menudeal", template: "mededeling", fields: { headline: "Menudeal: friet, snack en drinken", subline: "Nu voor maar € 7,50", bg: "hoofdkleur" }, duration_s: 8 },
      {
        label: "Openingstijden",
        template: "lijst",
        fields: { title: "Openingstijden", lines: lines("Maandag | Gesloten", "Dinsdag t/m donderdag | 11:30 - 20:00", "Vrijdag en zaterdag | 11:30 - 21:00", "Zondag | 16:00 - 20:00") },
        duration_s: 8,
      },
      { label: "Pinnen", template: "mededeling", fields: { headline: "Pinnen en contactloos betalen", subline: "Ook met je telefoon", bg: "accent" }, duration_s: 6 },
    ],
  },
  {
    id: "restaurant",
    label: "Restaurant",
    description: "Lunch- en dinerkaart (op tijd gepland), desserts, wijn en dranken, suggestie van de chef en allergieën.",
    presentation: "Menukaart",
    duration_s: 15,
    brand: {
      primary: "#7a5c3e",
      accent: "#c9a45c",
      font_heading: "playfair-display",
      font_body: "lato",
      style: { bg: "kleur", bg_color: "#1b1714", frame_corners: "recht", frame_border: "dun", frame_border_color: "accent", side_bar: "nee" },
    },
    menu: [
      {
        name: "Lunch",
        note: "Geserveerd van 11:30 tot 16:00",
        items: [
          ["Soep van de dag", [7.5], "Met brood en roomboter"],
          ["Tosti ham en kaas", [6.5], "Van zuurdesembrood"],
          ["Uitsmijter", [9.5], "Drie eieren met ham, kaas of spek"],
          ["Clubsandwich", [12.5], "Kip, spek, ei en tomaat, met friet"],
          ["Caesarsalade", [13.5], "Kip, parmezaan, croutons en ansjovisdressing"],
          ["Geitenkaassalade", [13.0], "Honing, walnoten en rode biet", "Vega"],
        ],
      },
      {
        name: "Voorgerechten",
        items: [
          ["Carpaccio", [13.5], "Truffelmayonaise, parmezaan en rucola"],
          ["Gamba's pil pil", [12.5], "Knoflook, peper en brood"],
          ["Burrata", [12.0], "Tomaat, basilicum en olijfolie", "Vega"],
          ["Tomatensoep", [7.5], "Met room en verse kruiden", "Vega"],
        ],
      },
      {
        name: "Hoofdgerechten",
        note: "Met friet en salade",
        items: [
          ["Biefstuk", [26.5], "Met peper- of champignonsaus"],
          ["Zalmfilet", [24.5], "Met beurre blanc en groenten"],
          ["Spareribs", [22.5], "Zoet of pittig gemarineerd"],
          ["Kipsaté", [19.5], "Met pindasaus en kroepoek"],
          ["Risotto", [19.5], "Paddenstoelen, truffel en parmezaan", "Vega"],
        ],
      },
      {
        name: "Desserts",
        items: [
          ["Dame blanche", [8.5], "Vanille-ijs met warme chocoladesaus"],
          ["Crème brûlée", [8.5]],
          ["Cheesecake", [8.0], "Met rood fruit"],
          ["Kaasplankje", [12.5], "Drie soorten kaas met vijgenbrood"],
          ["Koffie compleet", [9.5], "Met likeur, slagroom en lekkernijen"],
        ],
      },
      {
        name: "Wijn",
        labels: ["Glas", "Fles"],
        items: [
          ["Huiswijn wit", [5.5, 27.5], "Sauvignon blanc, Frankrijk"],
          ["Huiswijn rood", [5.5, 27.5], "Merlot, Frankrijk"],
          ["Rosé", [5.5, 27.5], "Côtes de Provence"],
          ["Prosecco", [6.5, 32.5], "Italië"],
        ],
      },
      {
        name: "Dranken",
        items: [
          ["Bier van de tap", [3.8]],
          ["Speciaalbier", [5.5], "Vraag naar de kaart"],
          ["Frisdrank", [3.2]],
          ["Verse jus d'orange", [4.5]],
          ["Koffie of thee", [3.0]],
          ["Cappuccino", [3.6]],
        ],
      },
    ],
    slides: [
      { label: "Welkom", template: "mededeling", fields: { headline: "Welkom bij {naam}", subline: "Neem gerust plaats, wij komen zo bij je" }, duration_s: 8 },
      { label: "Lunchkaart", template: "menu", menu: ["Lunch"], fields: { title: "", show_desc: "ja", euro: "nee" }, time: ["11:00", "16:00"] },
      { label: "Dinerkaart", template: "menu", menu: ["Voorgerechten", "Hoofdgerechten"], fields: { title: "Diner", show_desc: "ja", euro: "nee" }, time: ["16:00", "23:00"] },
      { label: "Desserts", template: "menu", menu: ["Desserts"], fields: { title: "", show_desc: "ja", euro: "nee" } },
      { label: "Wijn en dranken", template: "menu", menu: ["Wijn", "Dranken"], fields: { title: "Wijn en dranken", show_desc: "ja", euro: "nee" } },
      {
        label: "Suggestie van de chef",
        template: "info",
        fields: { title: "Suggestie van de chef", body: "Hertenstoof met rode kool, stoofpeertjes en aardappelpuree.\nVandaag voor €\u00a024,50. Vraag ook naar de bijpassende wijn." },
      },
      {
        label: "Allergieën",
        template: "info",
        fields: { title: "Allergieën en dieetwensen", body: "Heb je een allergie of volg je een dieet? Laat het ons weten.\nOnze keuken past veel gerechten graag voor je aan." },
        duration_s: 8,
      },
      { label: "Groepen", template: "mededeling", fields: { headline: "Iets te vieren?", subline: "Vraag naar de mogelijkheden voor groepen tot 40 personen", bg: "hoofdkleur" }, duration_s: 8 },
      {
        label: "Openingstijden",
        template: "lijst",
        fields: { title: "Openingstijden", lines: lines("Maandag en dinsdag | Gesloten", "Woensdag t/m zaterdag | 11:30 - 22:00", "Zondag | 12:00 - 21:00"), footnote: "Keuken open tot 21:00" },
        duration_s: 8,
      },
    ],
  },
  {
    id: "school",
    label: "School",
    description: "Mededelingen, agenda, bel- en pauzetijden, kantine met prijzen, vakanties en gevonden voorwerpen.",
    presentation: "Aula",
    duration_s: 12,
    brand: { primary: "#2e7d32", accent: "#ffb300", font_heading: "poppins", font_body: "open-sans", style: { frame_corners: "rond" } },
    menu: [
      {
        name: "Kantine",
        items: [
          ["Broodje kaas", [1.5]],
          ["Broodje gezond", [2.25]],
          ["Tosti", [1.75]],
          ["Soep", [1.5], "Alleen in de winter"],
          ["Fruit", [0.5]],
          ["Water", [1.0]],
          ["Chocomelk", [1.2]],
        ],
      },
    ],
    slides: [
      { label: "Welkom", template: "mededeling", fields: { headline: "Welkom op {naam}", subline: "Samen leren, samen groeien" } },
      {
        label: "Mededelingen",
        template: "lijst",
        fields: { title: "Mededelingen", lines: lines("Groep 7 en 8 | Schoolreisje: denk aan je toestemmingsformulier", "Gym | Vandaag in de grote zaal", "Bibliotheek | Boeken terugbrengen voor vrijdag") },
      },
      {
        label: "Agenda",
        template: "lijst",
        fields: { title: "Agenda", lines: lines("Datum | Studiedag: alle leerlingen vrij", "Datum | Ouderavond", "Datum | Sportdag", "Datum | Kerstviering"), footnote: "Alle data staan ook in de schoolapp." },
      },
      {
        label: "Bel- en pauzetijden",
        template: "lijst",
        fields: { title: "Bel- en pauzetijden", lines: lines("Deur open | 8:15", "Lessen beginnen | 8:30", "Kleine pauze | 10:15 - 10:30", "Middagpauze | 12:00 - 12:45", "Einde lesdag | 14:45") },
      },
      { label: "Kantine", template: "menu", menu: ["Kantine"], fields: { title: "", show_desc: "ja" } },
      { label: "Jarig", template: "mededeling", fields: { headline: "Hiep hiep hoera!", subline: "Deze week jarig: zet hier de namen", bg: "accent" }, duration_s: 8 },
      {
        label: "Gevonden voorwerpen",
        template: "info",
        fields: { title: "Gevonden voorwerpen", body: "Jas, gymtas of bidon kwijt? Kijk in de bak bij de conciërge.\nWat na de vakantie nog ligt, geven we aan een goed doel." },
      },
      {
        label: "Vakanties",
        template: "lijst",
        fields: { title: "Vakanties", lines: lines("Kerstvakantie | datum t/m datum", "Voorjaarsvakantie | datum t/m datum", "Meivakantie | datum t/m datum", "Zomervakantie | datum t/m datum") },
      },
    ],
  },
  {
    id: "sportschool",
    label: "Sportschool",
    description: "Rooster van de groepslessen, acties, openingstijden, huisregels, personal training en de shakebar.",
    presentation: "Hoofdscherm",
    duration_s: 10,
    brand: {
      primary: "#ff5a1f",
      accent: "#ffd166",
      font_heading: "oswald",
      font_body: "inter",
      style: { bg: "kleur", bg_color: "#111418", frame_corners: "recht" },
    },
    menu: [
      {
        name: "Shakebar",
        items: [
          ["Proteïneshake", [3.5], "Chocolade, vanille of aardbei"],
          ["Smoothie", [3.95], "Banaan en rood fruit", "Nieuw"],
          ["Proteïnereep", [2.5]],
          ["Energiedrank", [2.5]],
          ["Water", [1.75]],
        ],
      },
    ],
    slides: [
      { label: "Welkom", template: "mededeling", fields: { headline: "Welkom bij {naam}", subline: "Train slim, train samen", bg: "hoofdkleur" }, duration_s: 6 },
      {
        label: "Groepslessen",
        template: "lijst",
        fields: {
          title: "Groepslessen deze week",
          lines: lines("Maandag | Spinning 19:00 · Bodypump 20:00", "Dinsdag | Yoga 9:30 · Bootcamp 19:30", "Woensdag | Spinning 19:00 · Zumba 20:00", "Donderdag | HIIT 7:00 · Pilates 19:30", "Zaterdag | Bootcamp 9:30 buiten"),
          footnote: "Reserveer je plek in de app",
        },
        duration_s: 15,
      },
      { label: "Actie", template: "mededeling", fields: { headline: "Neem een vriend mee", subline: "Samen een week gratis trainen. Vraag het aan de balie" }, duration_s: 8 },
      {
        label: "Openingstijden",
        template: "lijst",
        fields: { title: "Openingstijden", lines: lines("Maandag t/m vrijdag | 6:30 - 23:00", "Zaterdag | 8:00 - 18:00", "Zondag | 9:00 - 16:00") },
      },
      {
        label: "Huisregels",
        template: "lijst",
        fields: { title: "Huisregels", lines: lines("Neem een handdoek mee", "Ruim je gewichten op", "Schone schoenen in de zalen", "Geef elkaar ruimte tussen de sets") },
      },
      {
        label: "Personal training",
        template: "info",
        fields: { title: "Personal training", body: "Sneller resultaat met een eigen schema en vaste coach.\nPlan een gratis intake bij de balie of in de app." },
      },
      { label: "Shakebar", template: "menu", menu: ["Shakebar"], fields: { title: "", show_desc: "ja" } },
      { label: "Tip", template: "mededeling", fields: { headline: "Tip: drink genoeg water", subline: "Minstens een halve liter per uur training", bg: "hoofdkleur" }, duration_s: 6 },
    ],
  },
  {
    id: "huisarts",
    label: "Wachtkamer huisarts",
    description: "Rustige dia's voor de wachtkamer: spreekuur, spoed, herhaalrecepten, afspraak afzeggen, griepprik, het team en nieuws.",
    presentation: "Wachtkamer",
    duration_s: 15,
    brand: { primary: "#00796b", accent: "#80cbc4", font_heading: "open-sans", font_body: "open-sans", style: { frame_shadow: "nee" } },
    slides: [
      { label: "Welkom", template: "mededeling", fields: { headline: "Welkom bij {naam}", subline: "Neem plaats in de wachtkamer. U wordt opgeroepen." } },
      {
        label: "Spreekuur en openingstijden",
        template: "lijst",
        fields: {
          title: "Spreekuur en openingstijden",
          lines: lines("Maandag t/m vrijdag | 8:00 - 17:00", "Telefonisch spreekuur | 8:00 - 10:00", "Pauze, telefonisch gesloten | 12:30 - 13:30"),
          footnote: "Weekend en feestdagen gesloten",
        },
      },
      { label: "Spoed", template: "mededeling", fields: { headline: "Spoed? Bel 112 bij levensgevaar", subline: "Avond, nacht en weekend: huisartsenpost 0900 - 123 45 67", bg: "kleur", bg_color: "#b71c1c" } },
      {
        label: "Herhaalrecepten",
        template: "info",
        fields: { title: "Herhaalrecept aanvragen", body: "Via de app, de website of de receptenlijn.\nVraagt u voor 10:00 aan? Dan ligt het de volgende werkdag na 15:00 klaar bij uw apotheek." },
      },
      {
        label: "Afspraak afzeggen",
        template: "info",
        fields: { title: "Kunt u niet komen?", body: "Zeg uw afspraak dan minstens 24 uur van tevoren af.\nZo kunnen we iemand anders helpen." },
      },
      {
        label: "Griepprik",
        template: "info",
        fields: { title: "Griepprik", body: "Bent u 60 jaar of ouder, of heeft u een chronische ziekte? Dan krijgt u een uitnodiging.\nDe griepprik geven we in oktober en november." },
      },
      {
        label: "Ons team",
        template: "lijst",
        fields: { title: "Ons team", lines: lines("Naam, huisarts: maandag, dinsdag en donderdag", "Naam, huisarts: woensdag en vrijdag", "Naam, praktijkondersteuner: maandag t/m donderdag", "De doktersassistenten: elke werkdag") },
      },
      {
        label: "Privacy",
        template: "info",
        fields: { title: "Liever iets privé bespreken?", body: "Zeg het tegen de assistente.\nWe zoeken dan een rustige plek, zodat niemand meeluistert." },
      },
      { label: "Nieuws", template: "nieuws", fields: { title: "Laatste nieuws", feed_url: "https://feeds.nos.nl/nosnieuwsalgemeen", source: "NOS" } },
    ],
  },
];

export const DEFAULT_BRANCH = "algemeen";

export function getBranch(id: string | undefined): Branch | undefined {
  return BRANCHES.find((b) => b.id === id);
}

const fill = (fields: Record<string, string>, orgName: string): Record<string, string> =>
  Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.replaceAll("{naam}", orgName)]));

type Queryable = Pick<PoolClient, "query"> | Db;

/**
 * Zet een branchesjabloon in een organisatie: een nieuwe presentatie met de dia's (uit), de
 * menukaart als die nog geen categorie met die naam heeft, en met `brand` ook de huisstijl.
 * Geeft het id van de presentatie.
 */
export async function applyBranch(db: Queryable, orgId: string, branch: Branch, opts: { orgName: string; brand: boolean }): Promise<string> {
  if (opts.brand) {
    const b = branch.brand;
    await db.query("UPDATE organizations SET brand_primary = $2, brand_accent = $3, font_heading = $4, font_body = $5, slide_style = $6 WHERE id = $1", [
      orgId,
      b.primary,
      b.accent,
      b.font_heading,
      b.font_body,
      b.style,
    ]);
  }

  // Menukaart: bestaande categorieën met dezelfde naam blijven staan; de rest komt erbij.
  const catIds = new Map<string, string>();
  if (branch.menu?.length) {
    const { rows: existing } = await db.query("SELECT id, name FROM menu_categories WHERE org_id = $1", [orgId]);
    for (const c of existing) catIds.set(String(c.name).toLowerCase(), c.id);
    const { rows: max } = await db.query("SELECT coalesce(max(position), -1)::int AS p FROM menu_categories WHERE org_id = $1", [orgId]);
    let pos: number = max[0].p + 1;
    for (const cat of branch.menu) {
      if (catIds.has(cat.name.toLowerCase())) continue;
      const { rows } = await db.query("INSERT INTO menu_categories (org_id, name, note, price_labels, position) VALUES ($1, $2, $3, $4, $5) RETURNING id", [
        orgId,
        cat.name,
        cat.note ?? "",
        cat.labels ?? [],
        pos++,
      ]);
      catIds.set(cat.name.toLowerCase(), rows[0].id);
      for (const [i, [name, prices, description, badge]] of cat.items.entries()) {
        await db.query("INSERT INTO menu_items (org_id, category_id, name, description, prices, badge, position) VALUES ($1, $2, $3, $4, $5, $6, $7)", [
          orgId,
          rows[0].id,
          name,
          description ?? "",
          prices.map((p) => Math.round(p * 100)),
          badge ?? "",
          i,
        ]);
      }
    }
  }

  const { rows: pres } = await db.query("INSERT INTO presentations (org_id, name, default_duration_s) VALUES ($1, $2, $3) RETURNING id", [
    orgId,
    branch.presentation,
    branch.duration_s,
  ]);
  const presentationId: string = pres[0].id;
  for (const [i, s] of branch.slides.entries()) {
    const fields = fill(s.fields, opts.orgName);
    if (s.menu) fields.categories = s.menu.map((n) => catIds.get(n.toLowerCase())).filter(Boolean).join(",");
    await db.query(
      `INSERT INTO slides (org_id, presentation_id, position, label, template, fields, enabled, duration_s, show_time_from, show_time_until)
       VALUES ($1, $2, $3, $4, $5, $6, false, $7, $8, $9)`,
      [orgId, presentationId, i, s.label, s.template, fields, s.duration_s ?? null, s.time?.[0] ?? null, s.time?.[1] ?? null],
    );
  }
  return presentationId;
}
