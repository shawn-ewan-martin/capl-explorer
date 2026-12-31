# CAPL Explorer

[English](https://github.com/shawn-ewan-martin/capl-explorer/blob/main/README.md) · [简体中文](https://github.com/shawn-ewan-martin/capl-explorer/blob/main/README.zh-CN.md) · **Deutsch**

CAPL Explorer ist eine VS Code-Erweiterung zum Durchsuchen von Vector CAPL-Quelldateien (`.can` und `.cin`). Version **1.3.1** bietet einen nach Kategorien gegliederten Symbolbaum, die native VS Code-Gliederung sowie Definitionsnavigation und Verweissuche.

CAPL Explorer wird unabhängig entwickelt. Die Oberfläche folgt der VS Code-Anzeigesprache und unterstützt Englisch, vereinfachtes Chinesisch und Deutsch.

## Funktionen

- Öffnen Sie **CAPL Explorer** in der Aktivitätsleiste. Über die VS Code-Funktion zum Verschieben von Ansichten lässt sich die Ansicht beispielsweise in den Explorer verschieben. Ein Klick auf ein Symbol öffnet und zentriert die zugehörige Quellcodezeile.
- Durchsuchen Sie Symbole in 12 Kategorien. Mit `/// <Gruppe>` über einer Funktion, einem Ereignis oder einem Testsymbol erstellen Sie eine Untergruppe. Die spitzen Klammern gehören zur Syntax, etwa in `/// <Demo>`. Gruppenordner lassen sich je Kategorie oder über die Steuerelemente der Ansicht ein- und ausklappen.
- Die native Gliederung und die Breadcrumb-Navigation zeigen aktive CAPL-Symbole in Quellcodereihenfolge. Strukturfelder und Enumerationswerte lassen sich in der Gliederung ausklappen.
- Die Erweiterung erkennt auch CAPL-Code, der in Zeilen- oder Blockkommentaren deaktiviert wurde. Solche Symbole sind im Symbolbaum und in der Schnellauswahl als **auskommentiert** gekennzeichnet.
- Springen Sie zu Definitionen, suchen Sie nach Verweisen, öffnen Sie Include-Dateien und filtern Sie den aktuellen Symbolbaum.
- Änderungen durch Bearbeiten, Speichern, Dateiwechsel und Diagnosen werden inkrementell übernommen. Der Baum kann dem Editorcursor folgen.
- Symbolpositionen erscheinen am Editorrand und in der Übersichtsleiste. Der Baum zeigt die Anzahl der VS Code-Fehler und -Warnungen sowie Kennzeichnungen für zugehörige Gruppen und Kategorien.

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
