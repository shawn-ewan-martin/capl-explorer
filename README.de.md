# CAPL Explorer

[English](https://github.com/shawn-ewan-martin/capl-explorer/blob/main/README.md) · [简体中文](https://github.com/shawn-ewan-martin/capl-explorer/blob/main/README.zh-CN.md) · **Deutsch**

Durchsuchen Sie CAPL-Quellcode für Vector CANoe (`.can` und `.cin`) in VS Code. Finden Sie Ereignisprozeduren, springen Sie von einem Aufruf zur Definition und sehen Sie, wo eine Hilfsfunktion im Arbeitsbereich verwendet wird.

[Über den Visual Studio Marketplace installieren](https://marketplace.visualstudio.com/items?itemName=shawn-martin.caplexplorer) · Oberfläche auf Deutsch, Englisch und vereinfachtem Chinesisch

## Highlights

- **CAPL-Symbole nach Aufgabe finden.** Im Symbolbaum finden Sie Ereignisprozeduren, Diagnoseereignisse, Funktionen und Testfälle. Mit `/// <Gruppe>` über einer Funktion, einem Ereignis oder einem Testsymbol legen Sie eine Untergruppe an.
- **Aufrufe über Dateigrenzen verfolgen.** Springen Sie in CAPL-Quellcode und auflösbaren Include-Dateien zur Definition oder suchen Sie alle Verweise. Die Ergebnisse erscheinen nach Dateien gruppiert in einer eigenen Ansicht.
- **Die Codestruktur im Blick behalten.** Verwenden Sie die native Gliederung und die Breadcrumb-Navigation von VS Code. Der Symbolbaum und die Schnellauswahl zeigen auch auskommentierte Symbole. Fehler und Warnungen erscheinen bei den zugehörigen Symbolen.

## Kurzdemo

Öffnen Sie [`demo-symbols.can`](media/demo-symbols.can) in VS Code, um eine einzelne, fiktive CAPL-Datei zu erkunden. Die Datei dient der Quellcode-Navigation. Der Include-Pfad und die Umgebungsvariable sind Platzhalter für eine CANoe-Konfiguration.

![CAPL Explorer zeigt alle 11 Symbolkategorien mit Einträgen in der fiktiven Demodatei](media/demo-navigation.png)

1. Öffnen Sie **CAPL Explorer** und klappen Sie den Symbolbaum auf. Die zwölfte Kategorie **Teststeuerung** ist reserviert und enthält in dieser Version keine Einträge. Die folgende Tabelle listet alle 12 Kategorien auf.
2. Öffnen Sie **System → Startup → on start**. Setzen Sie den Cursor auf `demoScale` und drücken Sie **F12**, um zur Definition in derselben Datei zu springen.
3. Drücken Sie **Umschalt+Alt+F12** auf dem Funktionsnamen, um die Definition und beide Aufrufe zu sehen. Im CAPL-Symbolbaum können Sie auch nach der auskommentierten Funktion `demoPreviousScale` suchen.

### Native Gliederung in VS Code

Lassen Sie dieselbe Datei geöffnet und klappen Sie unter **Explorer → Gliederung** zuerst **Variablen** und dann `DemoSample` und `DemoMode` auf. Klicken Sie auf `DemoActive`, um zur Deklaration zu springen.

![Die native VS Code-Gliederung zeigt das Feld reading unter DemoSample und die Werte DemoIdle und DemoActive unter DemoMode](media/demo-outline.png)

## Symbolkategorien

| Kategorie | Symbole |
| --- | --- |
| Include-Dateien | `#include` in einem `includes`-Block |
| Variablen | Variablen, `struct`- und `enum`-Deklarationen in `variables` oder `dcl_variables`. Der Baum zeigt Deklarationen auf oberster Ebene. Strukturfelder und Enumerationswerte stehen in der nativen Gliederung unter ihrem jeweiligen Typ. Enumerationswerte unterstützen auch die Definitions- und Verweisnavigation. |
| System | Ereignisse wie `on start`, `on preStart`, `on preStop`, `on stopMeasurement`, `on key`, `on timer` und `on msTimer` |
| Wertobjekte | Ereignisse wie `on envVar`, `on signal`, `on sysVar`, `on value_change` und `on value_update` |
| CAN | `on message`, `on busOff`, `on errorFrame`, `on errorActive`, `on errorPassive`, `on warningLimit` und weitere `on`-Ereignisse ohne eigene Kategorie |
| Diagnose | `on diagRequest`, `on diagRequestSent` und `on diagResponse` |
| Kartenfenster | `OnMapObjectClick` und Klickereignisse für Kartenobjekte |
| Testunterstützung | `on testContextCompleted` |
| Funktionen | CAPL-Funktionen einschließlich mehrzeiliger Deklarationen und Überladungen |
| Testfunktionen | `testfunction` und `export testfunction` |
| Testfälle | `testcase` und `export testcase` |
| Teststeuerung | Reservierte Kategorie mit der Designfarbe `caplexplorer.color.testControl`. Der Parser ordnet ihr derzeit keine Symbole zu. |

Baumeinträge zeigen Typen oder Signaturen, optionale Zeilennummern und den Diagnosestatus. Der Parser unterstützt mehrzeilige Struktur-, Enumerations- und Variablendeklarationen.

## Verwendung

1. Öffnen Sie eine `.can`- oder `.cin`-Datei und wählen Sie **CAPL Explorer** in der Aktivitätsleiste.
2. Öffnen Sie die gewünschten Kategorien und Gruppen. Klicken Sie dann auf ein Symbol, um zum Quellcode zu springen.
3. Über die Symbolleiste der Ansicht können Sie suchen, aktualisieren, Einstellungen öffnen oder alle Kategorien ein- und ausklappen. Das Ordnersymbol in einer Kategorie blendet ihre Gruppenordner ein oder aus.
4. Klicken Sie mit der rechten Maustaste auf einen Include-Eintrag und wählen Sie **Include-Datei öffnen**. Die Erweiterung löst den Pfad relativ zur aktuellen Datei oder zum Arbeitsbereich auf.

Beim Wechsel zwischen CAPL-Dateien zeigt der Baum die aktive Datei und stellt den gespeicherten Ausklappzustand und die Auswahl wieder her, sofern sie noch im Zwischenspeicher liegen. Die Einstellungen lassen sich über die Symbolleiste, die Befehlspalette oder das Tastenkürzel öffnen. Der aktuelle Baum bleibt dabei verfügbar.

### Definitionen und Verweise

- **F12** springt zur CAPL-Definition. Falls mehrere Definitionen passen, erscheint eine Auswahlliste.
- **Umschalt+Alt+F12** öffnet unten die Ansicht **CAPL-Verweise**. Ergebnisse sind nach Datei gruppiert und enthalten die Definition. Über die Symbolleiste können Sie die Ergebnisse löschen oder die Suche wiederholen.
- **Esc** bricht eine laufende Definitions- oder Verweissuche ab.

Die Navigation unterstützt Funktionen, Testfunktionen, Testfälle, Ereignisse mit einem einzelnen Bezeichner wie `OnMapObjectClick`, globale Variablen, Struktur- und Enumerationstypen, Enumerationswerte, Makros, Parameter und lokale Variablen. Überladungen werden anhand der Argumentanzahl und, soweit ableitbar, anhand der Argumenttypen eingegrenzt.

Die Suche verwendet CAPL-Dateien und Include-Beziehungen im Arbeitsbereich. Außerhalb eines Arbeitsbereichs berücksichtigt sie die aktive Datei, auflösbare Include-Dateien, offene CAPL-Dateien und, wenn die Verzeichnisstruktur es erlaubt, ein abgeleitetes Projektstammverzeichnis. Bei Änderungen am Code oder am Dateibestand kennzeichnet die Ansicht veraltete Positionen und fordert zur erneuten Suche auf.

## Befehle und Tastenkürzel

Die folgenden **CAPL Explorer**-Befehle stehen in der Befehlspalette zur Verfügung.

| Befehl | Windows / Linux | macOS | Aktion |
| --- | --- | --- | --- |
| Alle Funktionen markieren | `Strg+Alt+M` | `Cmd+Alt+M` | Die aktuelle CAPL-Datei neu analysieren und aktivierte Symbolmarkierungen aktualisieren. |
| Markierungen löschen | — | — | Den aktuellen Baum und die Editormarkierungen leeren. |
| Automatische Aktualisierung umschalten | `Strg+Alt+A` | `Cmd+Alt+A` | Die globale Einstellung für Aktualisierung beim Bearbeiten und Speichern umschalten. |
| Einstellungen | `Strg+Alt+,` | `Cmd+Alt+,` | Die Erweiterungseinstellungen öffnen und den aktuellen Baum beibehalten. |
| Gehe zu Definition (CAPL) | `F12` | `F12` | Zur Definition des Symbols am Cursor springen. |
| Alle Verweise suchen (CAPL) | `Umschalt+Alt+F12` | `Umschalt+Alt+F12` | Die Definition und die Verweise für das Symbol am Cursor suchen. |
| CAPL-Verweise löschen | — | — | Die Ergebnisansicht leeren. |
| CAPL-Verweissuche wiederholen | — | — | Erneut anhand der aufgelösten Definition suchen. Für `testWaitFor*` ohne Definition die Suche im Editor neu starten. |
| Suchen | — | — | Den Baum nach Name, Kategorie, Typ, Status `auskommentiert` oder Zeilennummer filtern und zu einem Treffer springen. |
| Aktualisieren | — | — | Die aktuelle CAPL-Datei neu analysieren. |
| Alle ausklappen | — | — | Alle obersten Kategorien ausklappen und den Zustand der Gruppenordner beibehalten. |
| Alle einklappen | — | — | Alle Kategorien und Gruppenordner einklappen. |
| CAPL Explorer-Ausgabe anzeigen | — | — | Den Ausgabekanal der Erweiterung öffnen und bei Bedarf erstellen. |

Die beiden Navigationsbefehle stehen auch im Kontextmenü des CAPL-Editors. Die Schaltflächen im Baum steuern die Gruppenordner. Ein Klick auf einen Verweis öffnet dessen Fundstelle. Aktionen für einzelne Einträge und der Abbruch mit **Esc** sind im jeweiligen Kontext verfügbar.

## Einstellungen

| Einstellung | Standard | Verhalten |
| --- | --- | --- |
| `caplexplorer.showSymbolMarkers` | `true` | Positionen von Symbolen der obersten Ebene am Editorrand und in der Übersichtsleiste markieren. |
| `caplexplorer.showLineNumber` | `true` | `L` und Zeilennummer in Baumeinträgen anzeigen. |
| `caplexplorer.showDiagnostics` | `true` | Fehler- und Warnfarben sowie Anzahlen an Symbolen und Punktmarkierungen an Gruppen und Kategorien anzeigen. |
| `caplexplorer.autoRefresh` | `true` | Beim Bearbeiten oder Speichern aktualisieren. Bei einem Wechsel der CAPL-Datei wird stets der zugehörige Baum angezeigt. |
| `caplexplorer.refreshDebounceMs` | `600` | Wartezeit in Millisekunden nach einer Bearbeitung. Bei `0` wird nur beim Dateiwechsel oder Speichern aktualisiert. |
| `caplexplorer.syncTreeWithCursor` | `true` | Das passende Symbol im sichtbaren Baum auswählen, wenn der Cursor in dessen Quellcodebereich wechselt. |

Die Symbolfarben aller 12 Kategorien lassen sich über die Designfarben `caplexplorer.color.*` anpassen.

## Installation

### VS Code Marketplace

Suchen Sie in der Erweiterungsansicht nach **CAPL Explorer** oder führen Sie in „Schnell öffnen“ (`Strg+P` / `Cmd+P`) den folgenden Befehl aus.

```text
ext install shawn-martin.caplexplorer
```

### Lokale VSIX-Datei

Öffnen Sie in der Erweiterungsansicht **Weitere Aktionen**, wählen Sie **Aus VSIX installieren...** und öffnen Sie `caplexplorer-1.3.1.vsix`. Laden Sie das Fenster neu, wenn VS Code Sie dazu auffordert.

Erforderlich ist VS Code **1.75.0** oder höher.

## Entwicklung und Build

Für lokale Entwicklung und Paketierung ist **Node.js 22** oder höher erforderlich.

- `npm ci` installiert die Versionen aus der Sperrdatei.
- `npm run compile` kompiliert TypeScript nach `out/`.
- `npm test` kompiliert und führt die automatisierten Regressionstests aus.
- `npm run package` führt die Regressionstests aus und erstellt eine lokale VSIX-Datei.

## Grenzen

CAPL Explorer analysiert Quelltext. Verwenden Sie den offiziellen CANoe CAPL Browser und Compiler für die CANoe-Projektanalyse und Kompilierung sowie CANoe für die Steuergeräte- und Busvalidierung.

Dynamischer Code, externe Datenbanksymbole, integrierte Funktionen und nicht auflösbare Include-Dateien können ohne Quelldefinition vorliegen. **Alle Verweise suchen** kann dann Aufrufe der neun integrierten Wartefunktionen `testWaitForAllJoinedEvents`, `testWaitForAnyJoinedEvent`, `testWaitForDiagRequestSent`, `testWaitForDiagResponse`, `testWaitForGenerateKeyFromSeed`, `testWaitForMessage`, `testWaitForSignalInRange`, `testWaitForTextEvent` und `testWaitForTimeout` unabhängig von der Groß- und Kleinschreibung suchen. Die Ergebnisse weisen auf die fehlende Quelldefinition hin. **Gehe zu Definition** benötigt eine Quelldefinition. Für andere integrierte Funktionen ohne Quelldefinition gilt diese Aufrufsuche nicht.

## Lizenz und Marken

Veröffentlicht unter der **MIT-Lizenz**, Copyright **Shawn Martin**. Siehe [LICENSE](https://github.com/shawn-ewan-martin/capl-explorer/blob/main/LICENSE).

Vector, CANoe und CAPL sind Marken der Vector Informatik GmbH. CAPL Explorer ist ein unabhängiges Projekt ohne Verbindung zu oder Unterstützung durch Vector.
