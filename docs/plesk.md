# De server draaien in Plesk

Hiervoor heb je Plesk met de **Docker**-extensie nodig, en een (sub)domein voor de signage, bijvoorbeeld
`signage.jouwdomein.nl`. Plesk regelt het domein en HTTPS (Let's Encrypt); de containers draaien
de database, de server en de worker die de dia's maakt.

De image `ghcr.io/bonzo261/signage-server` is openbaar, dus je hoeft nergens in te loggen.

## 1. Domein aanmaken

1. **Websites & Domains → Add Domain** (of *Add Subdomain*): bijvoorbeeld `signage.jouwdomein.nl`.
2. Zet bij **SSL/TLS Certificates** een gratis Let's Encrypt-certificaat aan, met doorsturen van http naar https.

## 2. De stack toevoegen

1. Ga naar **Docker → Stacks → Add Stack**.
2. Projectnaam: `signage`.
3. Kies **Editor** en plak de inhoud van [deploy/plesk/docker-compose.yml](../deploy/plesk/docker-compose.yml).
4. Vul de waarden met **VERVANG** in:
   - het databasewachtwoord, **op twee plekken hetzelfde** (`POSTGRES_PASSWORD` en in `DATABASE_URL`).
     Gebruik alleen letters en cijfers, anders klopt de `DATABASE_URL` niet;
   - `PUBLIC_URL`: het adres uit stap 1, met `https://`;
   - `PLATFORM_ADMINS`: jouw e-mailadres.
5. Klik op **Create**. Plesk haalt de images op en start drie containers.

## 3. Het domein naar de server sturen

1. Ga naar **Websites & Domains → signage.jouwdomein.nl → Docker Proxy Rules → Add Rule**.
2. URL: `/`. Container: `signage-server-1` (of hoe Plesk hem noemt). Poort: `3000`.
3. Opslaan.

Staat de container niet in de lijst? Gebruik dan de andere manier hieronder.

**Andere manier (zonder Docker Proxy Rules).** Ga naar **Apache & nginx Settings** van het domein, zet
*Proxy mode* uit, en zet bij **Additional nginx directives**:

```nginx
location ~ ^/ {
    proxy_pass http://127.0.0.1:3080;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_read_timeout 300s;
}
```

## 4. Grotere uploads toestaan (video's)

Video's mogen tot 200 MB zijn. Zet bij **Apache & nginx Settings → Additional nginx directives**:

```nginx
client_max_body_size 250m;
```

(Gebruik je al de andere manier uit stap 3, zet deze regel er dan boven.)

## 5. Eerste keer inloggen

1. Open `https://signage.jouwdomein.nl/signup` en maak je organisatie aan met het e-mailadres uit
   `PLATFORM_ADMINS`.
2. Ga naar **Platformbeheer** (in het menu onder je naam) en zet **Aanmelden sluiten**. Nieuwe klanten maak je voortaan daar aan.
   Vul bij **Platformbeheer > Instellingen** je contactgegevens, de prijs voor de homepage en de mailserver in.
3. Controleer: `https://signage.jouwdomein.nl/install` moet een script tonen dat begint met
   `SERVER="https://signage.jouwdomein.nl"`. Daarmee installeer je de spelers (zie [pi-installatie.md](pi-installatie.md)).

## Bijwerken

Na elke nieuwe versie op GitHub: **Docker → Stacks → signage → Pull** (nieuwe images ophalen) en daarna
**Deploy** of opnieuw starten. De database wordt bij het starten automatisch bijgewerkt, en de spelers werken
zichzelf daarna ook bij.

## Back-up

Alles staat in twee Docker-volumes: `signage-db` (database) en `signage-data` (geüploade foto's en video's,
gemaakte clips). Neem die mee in je back-up van de server.
