# Generator Raportów Sezonowych Piłkarzy

Narzędzie CLI do generowania raportów Excel na podstawie połączonych danych z:

- Transfermarkt, dla wartości rynkowej zawodnika
- WhoScored, dla statystyk sezonowych zawodnika

Skrypt tworzy jeden arkusz Excel, w którym każdy wiersz zawiera dane sezonowe wzbogacone informacjami z obu źródeł.

## Funkcje

- przyjmuje ID lub URL zawodnika z Transfermarkt
- przyjmuje ID lub URL zawodnika z WhoScored
- wylicza wartość rynkową dla:
  - września roku startowego sezonu
  - czerwca roku końcowego sezonu
- pobiera statystyki sezonowe z zakładki `History` w WhoScored
- eksportuje jeden zbiorczy raport `.xlsx`
- używa Playwright do otwarcia WhoScored w prawdziwej przeglądarce, gdy bezpośrednie żądania są blokowane przez Cloudflare

## Wymagania

- Node.js 20+
- npm
- połączenie z internetem
- Microsoft Edge albo Playwright Chromium

## Instalacja

Zainstaluj zależności:

```bash
npm install
```

Jeśli będzie potrzebne, doinstaluj przeglądarkę dla Playwright:

```bash
npx playwright install chromium
```

## Użycie

Uruchom skrypt bezpośrednio:

```bash
node .\player-season-report.mjs <transfermarkt-id-lub-url> <whoscored-id-lub-url>
```

Przykład:

```bash
node .\player-season-report.mjs 38253 29400
```

Możesz też użyć skryptów npm:

```bash
npm run report -- 38253 29400
```

Przykładowy skrót:

```bash
npm run report:lewandowski
```

## Wynik

Wygenerowany plik Excel zawiera główny arkusz: `Combined Seasons`.

Każdy wiersz zawiera między innymi:

- `Season`
- `Team`
- `Tournament`
- `Competition Type`
- `Position`
- `Nationality`
- `Age`
- `Apps Started`
- `Apps From Bench`
- `Minutes Played`
- `Goals`
- `Assists`
- `Yellow Cards`
- `Red Cards`
- `SpG`
- `PS%`
- `Aerials Won`
- `MotM`
- `Rating`
- `Transfermarkt Sep`
- `Transfermarkt Jun`
- `Change`
- `Change %`
- `Status`

Plik zawiera także arkusz `Summary` z podstawowymi informacjami o wygenerowanym raporcie.

## Uwagi O WhoScored

WhoScored może blokować bezpośrednie żądania przez Cloudflare.

Jeśli tak się stanie, skrypt automatycznie uruchamia Playwright i otwiera prawdziwe okno przeglądarki.

Przy pierwszym użyciu może być konieczne:

1. poczekać, aż przeglądarka się otworzy
2. przejść ręcznie challenge Cloudflare
3. pozwolić skryptowi dokończyć pobieranie danych

Profil przeglądarki jest zapisywany lokalnie w katalogu:

```text
.playwright-whoscored-profile/
```

To pomaga zachować sesję między kolejnymi uruchomieniami.

## Pliki Projektu

- [player-season-report.mjs](player-season-report.mjs) - główny skrypt CLI
- [package.json](package.json) - metadane projektu i skrypty npm
- [.gitignore](.gitignore) - ignorowane pliki generowane i zależności lokalne

## Autor

Karolina Hudziec