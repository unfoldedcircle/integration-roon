/**
 * Texts of the setup flow screens.
 *
 * @copyright (c) 2026 by Unfolded Circle ApS.
 * @license Mozilla Public License Version 2.0, see LICENSE for more details.
 */

/** A text in all languages of the driver metadata (`driver.json`). English is the fallback of the Remote. */
export type LanguageText = { [language: string]: string };

/** Confirmation screen: the user has to enable the extension in Roon. */
export const ENABLE_EXTENSION_TITLE: LanguageText = {
  en: "User action needed",
  de: "Aktion erforderlich",
  fr: "Action requise",
  it: "Azione richiesta",
  es: "Acción necesaria",
  pt: "Ação necessária",
  nl: "Actie vereist",
  da: "Handling påkrævet",
  no: "Handling kreves",
  sv: "Åtgärd krävs",
  fi: "Toimenpide tarvitaan",
  pl: "Wymagane działanie",
  hu: "Beavatkozás szükséges"
};

export const ENABLE_EXTENSION_MESSAGE: LanguageText = {
  en: "Please open Roon, navigate to *Settings/Extensions* and click *Enable* next to the Unfolded Circle Roon Integration.\n\nThen click Next.",
  de: "Bitte öffne Roon, gehe zu *Einstellungen/Erweiterungen* und klicke bei der Unfolded Circle Roon Integration auf *Aktivieren*.\n\nKlicke danach auf Weiter.",
  fr: "Ouvrez Roon, allez dans *Paramètres/Extensions* et cliquez sur *Activer* à côté de l'intégration Roon d'Unfolded Circle.\n\nCliquez ensuite sur Suivant.",
  it: "Apri Roon, vai su *Impostazioni/Estensioni* e fai clic su *Abilita* accanto all'integrazione Roon di Unfolded Circle.\n\nPoi fai clic su Avanti.",
  es: "Abre Roon, ve a *Ajustes/Extensiones* y haz clic en *Activar* junto a la integración Roon de Unfolded Circle.\n\nDespués haz clic en Siguiente.",
  pt: "Abre o Roon, vai a *Definições/Extensões* e clica em *Ativar* junto à integração Roon da Unfolded Circle.\n\nDepois clica em Seguinte.",
  nl: "Open Roon, ga naar *Instellingen/Extensies* en klik op *Inschakelen* naast de Unfolded Circle Roon-integratie.\n\nKlik daarna op Volgende.",
  da: "Åbn Roon, gå til *Indstillinger/Udvidelser* og klik på *Aktivér* ud for Unfolded Circle Roon-integrationen.\n\nKlik derefter på Næste.",
  no: "Åpne Roon, gå til *Innstillinger/Utvidelser* og klikk på *Aktiver* ved siden av Unfolded Circle Roon-integrasjonen.\n\nKlikk deretter på Neste.",
  sv: "Öppna Roon, gå till *Inställningar/Tillägg* och klicka på *Aktivera* bredvid Unfolded Circle Roon-integrationen.\n\nKlicka sedan på Nästa.",
  fi: "Avaa Roon, siirry kohtaan *Asetukset/Laajennukset* ja valitse *Ota käyttöön* Unfolded Circle Roon -integraation kohdalla.\n\nValitse sitten Seuraava.",
  pl: "Otwórz Roon, przejdź do *Ustawienia/Rozszerzenia* i kliknij *Włącz* obok integracji Roon Unfolded Circle.\n\nNastępnie kliknij Dalej.",
  hu: "Nyisd meg a Roont, lépj a *Beállítások/Bővítmények* menübe, és kattints az *Engedélyezés* gombra az Unfolded Circle Roon integráció mellett.\n\nEzután kattints a Tovább gombra."
};

/** Retry screen: a Roon Core answered, but the extension isn't enabled. */
export const NOT_ENABLED_TITLE: LanguageText = {
  en: "Extension not enabled",
  de: "Erweiterung nicht aktiviert",
  fr: "Extension non activée",
  it: "Estensione non abilitata",
  es: "Extensión no activada",
  pt: "Extensão não ativada",
  nl: "Extensie niet ingeschakeld",
  da: "Udvidelsen er ikke aktiveret",
  no: "Utvidelsen er ikke aktivert",
  sv: "Tillägget är inte aktiverat",
  fi: "Laajennusta ei ole otettu käyttöön",
  pl: "Rozszerzenie nie jest włączone",
  hu: "A bővítmény nincs engedélyezve"
};

export const NOT_ENABLED_MESSAGE: LanguageText = {
  en: "A Roon Core was found, but the extension is not enabled yet.\n\nOpen Roon, navigate to *Settings/Extensions* and click *Enable* next to the Unfolded Circle Roon Integration.\n\nThen click Next to try again.",
  de: "Ein Roon Core wurde gefunden, aber die Erweiterung ist noch nicht aktiviert.\n\nÖffne Roon, gehe zu *Einstellungen/Erweiterungen* und klicke bei der Unfolded Circle Roon Integration auf *Aktivieren*.\n\nKlicke danach auf Weiter, um es erneut zu versuchen.",
  fr: "Un Roon Core a été trouvé, mais l'extension n'est pas encore activée.\n\nOuvrez Roon, allez dans *Paramètres/Extensions* et cliquez sur *Activer* à côté de l'intégration Roon d'Unfolded Circle.\n\nCliquez ensuite sur Suivant pour réessayer.",
  it: "È stato trovato un Roon Core, ma l'estensione non è ancora abilitata.\n\nApri Roon, vai su *Impostazioni/Estensioni* e fai clic su *Abilita* accanto all'integrazione Roon di Unfolded Circle.\n\nPoi fai clic su Avanti per riprovare.",
  es: "Se ha encontrado un Roon Core, pero la extensión aún no está activada.\n\nAbre Roon, ve a *Ajustes/Extensiones* y haz clic en *Activar* junto a la integración Roon de Unfolded Circle.\n\nDespués haz clic en Siguiente para volver a intentarlo.",
  pt: "Foi encontrado um Roon Core, mas a extensão ainda não está ativada.\n\nAbre o Roon, vai a *Definições/Extensões* e clica em *Ativar* junto à integração Roon da Unfolded Circle.\n\nDepois clica em Seguinte para tentar novamente.",
  nl: "Er is een Roon Core gevonden, maar de extensie is nog niet ingeschakeld.\n\nOpen Roon, ga naar *Instellingen/Extensies* en klik op *Inschakelen* naast de Unfolded Circle Roon-integratie.\n\nKlik daarna op Volgende om het opnieuw te proberen.",
  da: "Der blev fundet en Roon Core, men udvidelsen er endnu ikke aktiveret.\n\nÅbn Roon, gå til *Indstillinger/Udvidelser* og klik på *Aktivér* ud for Unfolded Circle Roon-integrationen.\n\nKlik derefter på Næste for at prøve igen.",
  no: "En Roon Core ble funnet, men utvidelsen er ikke aktivert ennå.\n\nÅpne Roon, gå til *Innstillinger/Utvidelser* og klikk på *Aktiver* ved siden av Unfolded Circle Roon-integrasjonen.\n\nKlikk deretter på Neste for å prøve igjen.",
  sv: "En Roon Core hittades, men tillägget är inte aktiverat ännu.\n\nÖppna Roon, gå till *Inställningar/Tillägg* och klicka på *Aktivera* bredvid Unfolded Circle Roon-integrationen.\n\nKlicka sedan på Nästa för att försöka igen.",
  fi: "Roon Core löytyi, mutta laajennusta ei ole vielä otettu käyttöön.\n\nAvaa Roon, siirry kohtaan *Asetukset/Laajennukset* ja valitse *Ota käyttöön* Unfolded Circle Roon -integraation kohdalla.\n\nValitse sitten Seuraava yrittääksesi uudelleen.",
  pl: "Znaleziono Roon Core, ale rozszerzenie nie jest jeszcze włączone.\n\nOtwórz Roon, przejdź do *Ustawienia/Rozszerzenia* i kliknij *Włącz* obok integracji Roon Unfolded Circle.\n\nNastępnie kliknij Dalej, aby spróbować ponownie.",
  hu: "Találtunk egy Roon Core-t, de a bővítmény még nincs engedélyezve.\n\nNyisd meg a Roont, lépj a *Beállítások/Bővítmények* menübe, és kattints az *Engedélyezés* gombra az Unfolded Circle Roon integráció mellett.\n\nEzután kattints a Tovább gombra az újrapróbálkozáshoz."
};

/** Retry screen: no Roon Core answered the discovery. */
export const CORE_NOT_FOUND_TITLE: LanguageText = {
  en: "No Roon Core found",
  de: "Kein Roon Core gefunden",
  fr: "Aucun Roon Core trouvé",
  it: "Nessun Roon Core trovato",
  es: "No se ha encontrado ningún Roon Core",
  pt: "Nenhum Roon Core encontrado",
  nl: "Geen Roon Core gevonden",
  da: "Ingen Roon Core fundet",
  no: "Ingen Roon Core funnet",
  sv: "Ingen Roon Core hittades",
  fi: "Roon Corea ei löytynyt",
  pl: "Nie znaleziono Roon Core",
  hu: "Nem található Roon Core"
};

export const CORE_NOT_FOUND_MESSAGE: LanguageText = {
  en: "No Roon Core was found on the network.\n\nMake sure the Roon Server is running and connected to the same network as the Remote.\n\nThen click Next to try again.",
  de: "Im Netzwerk wurde kein Roon Core gefunden.\n\nStelle sicher, dass der Roon Server läuft und mit demselben Netzwerk wie die Remote verbunden ist.\n\nKlicke danach auf Weiter, um es erneut zu versuchen.",
  fr: "Aucun Roon Core n'a été trouvé sur le réseau.\n\nVérifiez que le Roon Server est en cours d'exécution et connecté au même réseau que la Remote.\n\nCliquez ensuite sur Suivant pour réessayer.",
  it: "Nessun Roon Core è stato trovato nella rete.\n\nAssicurati che Roon Server sia in esecuzione e collegato alla stessa rete del Remote.\n\nPoi fai clic su Avanti per riprovare.",
  es: "No se ha encontrado ningún Roon Core en la red.\n\nAsegúrate de que Roon Server está en ejecución y conectado a la misma red que el Remote.\n\nDespués haz clic en Siguiente para volver a intentarlo.",
  pt: "Não foi encontrado nenhum Roon Core na rede.\n\nCertifica-te de que o Roon Server está em execução e ligado à mesma rede que o Remote.\n\nDepois clica em Seguinte para tentar novamente.",
  nl: "Er is geen Roon Core gevonden in het netwerk.\n\nControleer of de Roon Server actief is en met hetzelfde netwerk is verbonden als de Remote.\n\nKlik daarna op Volgende om het opnieuw te proberen.",
  da: "Der blev ikke fundet nogen Roon Core på netværket.\n\nKontrollér, at Roon Server kører og er forbundet til samme netværk som Remote.\n\nKlik derefter på Næste for at prøve igen.",
  no: "Ingen Roon Core ble funnet på nettverket.\n\nKontroller at Roon Server kjører og er koblet til samme nettverk som Remote.\n\nKlikk deretter på Neste for å prøve igjen.",
  sv: "Ingen Roon Core hittades i nätverket.\n\nKontrollera att Roon Server körs och är ansluten till samma nätverk som Remote.\n\nKlicka sedan på Nästa för att försöka igen.",
  fi: "Verkosta ei löytynyt Roon Corea.\n\nVarmista, että Roon Server on käynnissä ja yhdistetty samaan verkkoon kuin Remote.\n\nValitse sitten Seuraava yrittääksesi uudelleen.",
  pl: "W sieci nie znaleziono Roon Core.\n\nUpewnij się, że Roon Server jest uruchomiony i podłączony do tej samej sieci co Remote.\n\nNastępnie kliknij Dalej, aby spróbować ponownie.",
  hu: "A hálózaton nem található Roon Core.\n\nEllenőrizd, hogy a Roon Server fut-e, és ugyanahhoz a hálózathoz csatlakozik-e, mint a Remote.\n\nEzután kattints a Tovább gombra az újrapróbálkozáshoz."
};

/** Zone selection screen. */
export const SELECT_ZONES_TITLE: LanguageText = {
  en: "Zones and settings",
  de: "Zonen und Einstellungen",
  fr: "Zones et paramètres",
  it: "Zone e impostazioni",
  es: "Zonas y ajustes",
  pt: "Zonas e definições",
  nl: "Zones en instellingen",
  da: "Zoner og indstillinger",
  no: "Soner og innstillinger",
  sv: "Zoner och inställningar",
  fi: "Alueet ja asetukset",
  pl: "Strefy i ustawienia",
  hu: "Zónák és beállítások"
};

export const SELECT_ZONES_LABEL: LanguageText = {
  en: "Zones",
  de: "Zonen",
  fr: "Zones",
  it: "Zone",
  es: "Zonas",
  pt: "Zonas",
  nl: "Zones",
  da: "Zoner",
  no: "Soner",
  sv: "Zoner",
  fi: "Alueet",
  pl: "Strefy",
  hu: "Zónák"
};

export const SELECT_ZONES_MESSAGE: LanguageText = {
  en: "Select the Roon zones to use with the Remote. A zone which is not selected gets no entity and is not offered again until you select it here.",
  de: "Wähle die Roon-Zonen aus, die du mit der Remote verwenden möchtest. Eine nicht ausgewählte Zone erhält keine Entität und wird nicht mehr angeboten, bis du sie hier auswählst.",
  fr: "Sélectionnez les zones Roon à utiliser avec la Remote. Une zone non sélectionnée ne reçoit pas d'entité et n'est plus proposée tant que vous ne la sélectionnez pas ici.",
  it: "Seleziona le zone Roon da usare con il Remote. Una zona non selezionata non riceve un'entità e non viene più proposta finché non la selezioni qui.",
  es: "Selecciona las zonas de Roon que quieres usar con el Remote. Una zona no seleccionada no recibe ninguna entidad y no se vuelve a ofrecer hasta que la selecciones aquí.",
  pt: "Seleciona as zonas Roon a utilizar com o Remote. Uma zona não selecionada não recebe uma entidade e não volta a ser proposta até a selecionares aqui.",
  nl: "Selecteer de Roon-zones die je met de Remote wilt gebruiken. Een niet-geselecteerde zone krijgt geen entiteit en wordt niet meer aangeboden totdat je deze hier selecteert.",
  da: "Vælg de Roon-zoner, du vil bruge med Remote. En zone, der ikke er valgt, får ingen entitet og tilbydes ikke igen, før du vælger den her.",
  no: "Velg Roon-sonene du vil bruke med Remote. En sone som ikke er valgt, får ingen entitet og tilbys ikke igjen før du velger den her.",
  sv: "Välj de Roon-zoner du vill använda med Remote. En zon som inte är vald får ingen entitet och erbjuds inte igen förrän du väljer den här.",
  fi: "Valitse Roon-alueet, joita haluat käyttää Remoten kanssa. Valitsematon alue ei saa entiteettiä, eikä sitä tarjota uudelleen ennen kuin valitset sen täällä.",
  pl: "Wybierz strefy Roon, których chcesz używać z Remote. Strefa, która nie jest wybrana, nie otrzymuje encji i nie jest ponownie oferowana, dopóki nie wybierzesz jej tutaj.",
  hu: "Válaszd ki a Remote-tal használni kívánt Roon zónákat. A ki nem választott zóna nem kap entitást, és nem jelenik meg újra, amíg itt ki nem választod."
};

/** Suffix of the name of a configured zone which is currently not available in Roon. */
export const ZONE_OFFLINE_SUFFIX: LanguageText = {
  en: "(offline)",
  de: "(offline)",
  fr: "(hors ligne)",
  it: "(offline)",
  es: "(sin conexión)",
  pt: "(offline)",
  nl: "(offline)",
  da: "(offline)",
  no: "(frakoblet)",
  sv: "(offline)",
  fi: "(offline)",
  pl: "(offline)",
  hu: "(offline)"
};

/** Setting on the zones screen: number of device volume steps per volume up / down command. */
export const VOLUME_STEP_LABEL: LanguageText = {
  en: "Volume step per key press (0 = automatic)",
  de: "Lautstärkeschritt pro Tastendruck (0 = automatisch)",
  fr: "Pas de volume par appui de touche (0 = automatique)",
  it: "Passo del volume per pressione del tasto (0 = automatico)",
  es: "Paso de volumen por pulsación de tecla (0 = automático)",
  pt: "Passo de volume por toque de tecla (0 = automático)",
  nl: "Volumestap per toetsdruk (0 = automatisch)",
  da: "Lydstyrketrin pr. tastetryk (0 = automatisk)",
  no: "Volumtrinn per tastetrykk (0 = automatisk)",
  sv: "Volymsteg per knapptryckning (0 = automatiskt)",
  fi: "Äänenvoimakkuuden askel näppäinpainallusta kohden (0 = automaattinen)",
  pl: "Krok głośności na naciśnięcie przycisku (0 = automatycznie)",
  hu: "Hangerőlépés gombnyomásonként (0 = automatikus)"
};

/** Setting on the zones screen: volume up / down and mute change all outputs of a grouped zone. */
export const GROUP_VOLUME_LABEL: LanguageText = {
  en: "Volume up / down and mute change all outputs of a grouped zone",
  de: "Lauter / Leiser und Stummschaltung ändern alle Ausgänge einer gruppierten Zone",
  fr: "Volume +/- et sourdine agissent sur toutes les sorties d'une zone groupée",
  it: "Volume +/- e muto agiscono su tutte le uscite di una zona raggruppata",
  es: "Volumen +/- y silencio actúan sobre todas las salidas de una zona agrupada",
  pt: "Volume +/- e silêncio atuam em todas as saídas de uma zona agrupada",
  nl: "Volume +/- en dempen gelden voor alle uitgangen van een gegroepeerde zone",
  da: "Lydstyrke +/- og lydløs gælder for alle udgange i en grupperet zone",
  no: "Volum +/- og demping gjelder alle utganger i en gruppert sone",
  sv: "Volym +/- och ljud av gäller alla utgångar i en grupperad zon",
  fi: "Äänenvoimakkuus +/- ja mykistys koskevat kaikkia ryhmitetyn alueen lähtöjä",
  pl: "Głośność +/- i wyciszenie dotyczą wszystkich wyjść zgrupowanej strefy",
  hu: "A hangerő +/- és a némítás egy csoportosított zóna összes kimenetére vonatkozik"
};

/** Zones screen: label of the settings section. */
export const SETTINGS_LABEL: LanguageText = {
  en: "Settings",
  de: "Einstellungen",
  fr: "Paramètres",
  it: "Impostazioni",
  es: "Ajustes",
  pt: "Definições",
  nl: "Instellingen",
  da: "Indstillinger",
  no: "Innstillinger",
  sv: "Inställningar",
  fi: "Asetukset",
  pl: "Ustawienia",
  hu: "Beállítások"
};

/** Zones screen: no Roon zone exists. */
export const NO_ZONES_MESSAGE: LanguageText = {
  en: "No Roon zones found. Zones are offered as new entities as soon as they are available in Roon.",
  de: "Keine Roon-Zonen gefunden. Zonen werden als neue Entitäten angeboten, sobald sie in Roon verfügbar sind.",
  fr: "Aucune zone Roon trouvée. Les zones sont proposées comme nouvelles entités dès qu'elles sont disponibles dans Roon.",
  it: "Nessuna zona Roon trovata. Le zone vengono proposte come nuove entità non appena sono disponibili in Roon.",
  es: "No se han encontrado zonas de Roon. Las zonas se ofrecen como nuevas entidades en cuanto están disponibles en Roon.",
  pt: "Não foram encontradas zonas Roon. As zonas são propostas como novas entidades assim que estiverem disponíveis no Roon.",
  nl: "Geen Roon-zones gevonden. Zones worden als nieuwe entiteiten aangeboden zodra ze in Roon beschikbaar zijn.",
  da: "Ingen Roon-zoner fundet. Zoner tilbydes som nye entiteter, så snart de er tilgængelige i Roon.",
  no: "Fant ingen Roon-soner. Soner tilbys som nye entiteter så snart de er tilgjengelige i Roon.",
  sv: "Inga Roon-zoner hittades. Zoner erbjuds som nya entiteter så snart de är tillgängliga i Roon.",
  fi: "Roon-alueita ei löytynyt. Alueita tarjotaan uusina entiteetteinä heti, kun ne ovat käytettävissä Roonissa.",
  pl: "Nie znaleziono stref Roon. Strefy są oferowane jako nowe encje, gdy tylko staną się dostępne w Roon.",
  hu: "Nem található Roon zóna. A zónák új entitásként jelennek meg, amint elérhetők a Roonban."
};

/** Configuration screen of a reconfiguration: title. */
export const CONFIGURATION_TITLE: LanguageText = {
  en: "Configuration",
  de: "Konfiguration",
  fr: "Configuration",
  it: "Configurazione",
  es: "Configuración",
  pt: "Configuração",
  nl: "Configuratie",
  da: "Konfiguration",
  no: "Konfigurasjon",
  sv: "Konfiguration",
  fi: "Määritykset",
  pl: "Konfiguracja",
  hu: "Konfiguráció"
};

/** Configuration screen: label of the connection status. */
export const STATUS_LABEL: LanguageText = {
  en: "Roon Core",
  de: "Roon Core",
  fr: "Roon Core",
  it: "Roon Core",
  es: "Roon Core",
  pt: "Roon Core",
  nl: "Roon Core",
  da: "Roon Core",
  no: "Roon Core",
  sv: "Roon Core",
  fi: "Roon Core",
  pl: "Roon Core",
  hu: "Roon Core"
};

/** Configuration screen: paired with a Roon Core. `{core}` is replaced with the name of the Core. */
export const STATUS_CONNECTED: LanguageText = {
  en: "Connected to the Roon Core *{core}*.",
  de: "Verbunden mit dem Roon Core *{core}*.",
  fr: "Connecté au Roon Core *{core}*.",
  it: "Connesso al Roon Core *{core}*.",
  es: "Conectado al Roon Core *{core}*.",
  pt: "Ligado ao Roon Core *{core}*.",
  nl: "Verbonden met de Roon Core *{core}*.",
  da: "Forbundet til Roon Core *{core}*.",
  no: "Koblet til Roon Core *{core}*.",
  sv: "Ansluten till Roon Core *{core}*.",
  fi: "Yhdistetty Roon Coreen *{core}*.",
  pl: "Połączono z Roon Core *{core}*.",
  hu: "Csatlakoztatva a(z) *{core}* Roon Core-hoz."
};

/** Configuration screen: not paired with a Roon Core. */
export const STATUS_NOT_CONNECTED: LanguageText = {
  en: "Not connected to a Roon Core.",
  de: "Nicht mit einem Roon Core verbunden.",
  fr: "Non connecté à un Roon Core.",
  it: "Non connesso a un Roon Core.",
  es: "No conectado a ningún Roon Core.",
  pt: "Sem ligação a um Roon Core.",
  nl: "Niet verbonden met een Roon Core.",
  da: "Ikke forbundet til en Roon Core.",
  no: "Ikke koblet til en Roon Core.",
  sv: "Inte ansluten till en Roon Core.",
  fi: "Ei yhteyttä Roon Coreen.",
  pl: "Brak połączenia z Roon Core.",
  hu: "Nincs kapcsolat Roon Core-ral."
};

/** Configuration screen: the manually entered Core address. `{address}` is replaced with the address. */
export const STATUS_ADDRESS: LanguageText = {
  en: "Roon Core address: {address}",
  de: "Adresse des Roon Core: {address}",
  fr: "Adresse du Roon Core : {address}",
  it: "Indirizzo del Roon Core: {address}",
  es: "Dirección del Roon Core: {address}",
  pt: "Endereço do Roon Core: {address}",
  nl: "Adres van de Roon Core: {address}",
  da: "Roon Core-adresse: {address}",
  no: "Roon Core-adresse: {address}",
  sv: "Roon Core-adress: {address}",
  fi: "Roon Coren osoite: {address}",
  pl: "Adres Roon Core: {address}",
  hu: "Roon Core címe: {address}"
};

/** Configuration screen: label of the action dropdown. */
export const ACTION_LABEL: LanguageText = {
  en: "Action",
  de: "Aktion",
  fr: "Action",
  it: "Azione",
  es: "Acción",
  pt: "Ação",
  nl: "Actie",
  da: "Handling",
  no: "Handling",
  sv: "Åtgärd",
  fi: "Toiminto",
  pl: "Działanie",
  hu: "Művelet"
};

/** Action: select the zones and change the settings. */
export const ACTION_ZONES: LanguageText = {
  en: "Select zones and settings",
  de: "Zonen und Einstellungen auswählen",
  fr: "Choisir les zones et les paramètres",
  it: "Selezionare zone e impostazioni",
  es: "Seleccionar zonas y ajustes",
  pt: "Selecionar zonas e definições",
  nl: "Zones en instellingen kiezen",
  da: "Vælg zoner og indstillinger",
  no: "Velg soner og innstillinger",
  sv: "Välj zoner och inställningar",
  fi: "Valitse alueet ja asetukset",
  pl: "Wybierz strefy i ustawienia",
  hu: "Zónák és beállítások kiválasztása"
};

/** Action: forget the paired Roon Core and pair with another one. Also the title of its screen. */
export const ACTION_CORE: LanguageText = {
  en: "Connect to another Roon Core",
  de: "Mit einem anderen Roon Core verbinden",
  fr: "Se connecter à un autre Roon Core",
  it: "Connettersi a un altro Roon Core",
  es: "Conectar con otro Roon Core",
  pt: "Ligar a outro Roon Core",
  nl: "Verbinden met een andere Roon Core",
  da: "Forbind til en anden Roon Core",
  no: "Koble til en annen Roon Core",
  sv: "Anslut till en annan Roon Core",
  fi: "Yhdistä toiseen Roon Coreen",
  pl: "Połącz z innym Roon Core",
  hu: "Csatlakozás egy másik Roon Core-hoz"
};

/** Action: start over with all current zones and the default settings. The Roon pairing is kept. */
export const ACTION_RESET: LanguageText = {
  en: "Reset zones and settings",
  de: "Zonen und Einstellungen zurücksetzen",
  fr: "Réinitialiser les zones et les paramètres",
  it: "Ripristinare zone e impostazioni",
  es: "Restablecer zonas y ajustes",
  pt: "Repor zonas e definições",
  nl: "Zones en instellingen resetten",
  da: "Nulstil zoner og indstillinger",
  no: "Tilbakestill soner og innstillinger",
  sv: "Återställ zoner och inställningar",
  fi: "Palauta alueet ja asetukset",
  pl: "Resetuj strefy i ustawienia",
  hu: "Zónák és beállítások visszaállítása"
};

/** Action: delete zones, settings and the Roon pairing. */
export const ACTION_DELETE: LanguageText = {
  en: "Delete all configuration data",
  de: "Alle Konfigurationsdaten löschen",
  fr: "Supprimer toutes les données de configuration",
  it: "Eliminare tutti i dati di configurazione",
  es: "Eliminar todos los datos de configuración",
  pt: "Eliminar todos os dados de configuração",
  nl: "Alle configuratiegegevens verwijderen",
  da: "Slet alle konfigurationsdata",
  no: "Slett alle konfigurasjonsdata",
  sv: "Radera alla konfigurationsdata",
  fi: "Poista kaikki määritystiedot",
  pl: "Usuń wszystkie dane konfiguracji",
  hu: "Az összes konfigurációs adat törlése"
};

/** Screen of the action to connect to another Roon Core. */
export const CORE_MESSAGE: LanguageText = {
  en: "The integration forgets the current Roon Core. On the next screen, you enable the extension in Roon on the Roon Core you want to use.\n\nLeave the address empty to find the Roon Core automatically.",
  de: "Die Integration vergisst den aktuellen Roon Core. Im nächsten Schritt aktivierst du die Erweiterung in Roon auf dem Roon Core, den du verwenden möchtest.\n\nLass die Adresse leer, um den Roon Core automatisch zu finden.",
  fr: "L'intégration oublie le Roon Core actuel. À l'étape suivante, vous activez l'extension dans Roon sur le Roon Core que vous voulez utiliser.\n\nLaissez l'adresse vide pour trouver le Roon Core automatiquement.",
  it: "L'integrazione dimentica il Roon Core attuale. Nel passaggio successivo abiliti l'estensione in Roon sul Roon Core che vuoi usare.\n\nLascia vuoto l'indirizzo per trovare il Roon Core automaticamente.",
  es: "La integración olvida el Roon Core actual. En el siguiente paso, activas la extensión en Roon en el Roon Core que quieras usar.\n\nDeja la dirección vacía para encontrar el Roon Core automáticamente.",
  pt: "A integração esquece o Roon Core atual. No passo seguinte, ativas a extensão no Roon no Roon Core que queres usar.\n\nDeixa o endereço vazio para encontrar o Roon Core automaticamente.",
  nl: "De integratie vergeet de huidige Roon Core. In de volgende stap schakel je de extensie in Roon in op de Roon Core die je wilt gebruiken.\n\nLaat het adres leeg om de Roon Core automatisch te vinden.",
  da: "Integrationen glemmer den nuværende Roon Core. I næste trin aktiverer du udvidelsen i Roon på den Roon Core, du vil bruge.\n\nLad adressen være tom for at finde Roon Core automatisk.",
  no: "Integrasjonen glemmer gjeldende Roon Core. I neste trinn aktiverer du utvidelsen i Roon på Roon Core-en du vil bruke.\n\nLa adressen stå tom for å finne Roon Core automatisk.",
  sv: "Integrationen glömmer den nuvarande Roon Core. I nästa steg aktiverar du tillägget i Roon på den Roon Core du vill använda.\n\nLämna adressen tom för att hitta Roon Core automatiskt.",
  fi: "Integraatio unohtaa nykyisen Roon Coren. Seuraavassa vaiheessa otat laajennuksen käyttöön Roonissa siinä Roon Coressa, jota haluat käyttää.\n\nJätä osoite tyhjäksi, jotta Roon Core löydetään automaattisesti.",
  pl: "Integracja zapomni bieżący Roon Core. W następnym kroku włączysz rozszerzenie w Roon na Roon Core, którego chcesz używać.\n\nPozostaw adres pusty, aby automatycznie znaleźć Roon Core.",
  hu: "Az integráció elfelejti a jelenlegi Roon Core-t. A következő lépésben engedélyezed a bővítményt a Roonban azon a Roon Core-on, amelyet használni szeretnél.\n\nHagyd üresen a címet a Roon Core automatikus kereséséhez."
};

/** Text field for a manually entered Roon Core address. */
export const ADDRESS_LABEL: LanguageText = {
  en: "Roon Core address (optional, e.g. 192.168.1.20 or 192.168.1.20:9330)",
  de: "Adresse des Roon Core (optional, z. B. 192.168.1.20 oder 192.168.1.20:9330)",
  fr: "Adresse du Roon Core (facultatif, p. ex. 192.168.1.20 ou 192.168.1.20:9330)",
  it: "Indirizzo del Roon Core (facoltativo, ad es. 192.168.1.20 o 192.168.1.20:9330)",
  es: "Dirección del Roon Core (opcional, p. ej. 192.168.1.20 o 192.168.1.20:9330)",
  pt: "Endereço do Roon Core (opcional, p. ex. 192.168.1.20 ou 192.168.1.20:9330)",
  nl: "Adres van de Roon Core (optioneel, bijv. 192.168.1.20 of 192.168.1.20:9330)",
  da: "Roon Core-adresse (valgfri, f.eks. 192.168.1.20 eller 192.168.1.20:9330)",
  no: "Roon Core-adresse (valgfritt, f.eks. 192.168.1.20 eller 192.168.1.20:9330)",
  sv: "Roon Core-adress (valfritt, t.ex. 192.168.1.20 eller 192.168.1.20:9330)",
  fi: "Roon Coren osoite (valinnainen, esim. 192.168.1.20 tai 192.168.1.20:9330)",
  pl: "Adres Roon Core (opcjonalnie, np. 192.168.1.20 lub 192.168.1.20:9330)",
  hu: "Roon Core címe (opcionális, pl. 192.168.1.20 vagy 192.168.1.20:9330)"
};

/** The entered Roon Core address is not valid. */
export const ADDRESS_INVALID: LanguageText = {
  en: "The address is not valid. Enter an IP address or host name, optionally followed by a colon and the port.",
  de: "Die Adresse ist ungültig. Gib eine IP-Adresse oder einen Hostnamen ein, optional gefolgt von einem Doppelpunkt und dem Port.",
  fr: "L'adresse n'est pas valide. Saisissez une adresse IP ou un nom d'hôte, éventuellement suivi de deux-points et du port.",
  it: "L'indirizzo non è valido. Inserisci un indirizzo IP o un nome host, eventualmente seguito da due punti e dalla porta.",
  es: "La dirección no es válida. Introduce una dirección IP o un nombre de host, opcionalmente seguido de dos puntos y el puerto.",
  pt: "O endereço não é válido. Introduz um endereço IP ou um nome de anfitrião, opcionalmente seguido de dois pontos e da porta.",
  nl: "Het adres is ongeldig. Voer een IP-adres of hostnaam in, eventueel gevolgd door een dubbele punt en de poort.",
  da: "Adressen er ugyldig. Angiv en IP-adresse eller et værtsnavn, eventuelt efterfulgt af et kolon og porten.",
  no: "Adressen er ugyldig. Skriv inn en IP-adresse eller et vertsnavn, eventuelt etterfulgt av et kolon og porten.",
  sv: "Adressen är ogiltig. Ange en IP-adress eller ett värdnamn, eventuellt följt av ett kolon och porten.",
  fi: "Osoite ei kelpaa. Anna IP-osoite tai isäntänimi, valinnaisesti kaksoispisteen ja portin kanssa.",
  pl: "Adres jest nieprawidłowy. Wpisz adres IP lub nazwę hosta, opcjonalnie z dwukropkiem i numerem portu.",
  hu: "A cím érvénytelen. Adj meg egy IP-címet vagy gépnevet, opcionálisan kettősponttal és a porttal."
};

/** Retry screen if no Roon Core was found: hint for the address field. */
export const CORE_NOT_FOUND_ADDRESS_HINT: LanguageText = {
  en: "If the Roon Core isn't found automatically in your network, enter its address.",
  de: "Wird der Roon Core in deinem Netzwerk nicht automatisch gefunden, gib seine Adresse ein.",
  fr: "Si le Roon Core n'est pas trouvé automatiquement sur votre réseau, saisissez son adresse.",
  it: "Se il Roon Core non viene trovato automaticamente nella tua rete, inserisci il suo indirizzo.",
  es: "Si el Roon Core no se encuentra automáticamente en tu red, introduce su dirección.",
  pt: "Se o Roon Core não for encontrado automaticamente na tua rede, introduz o respetivo endereço.",
  nl: "Als de Roon Core niet automatisch in je netwerk wordt gevonden, voer dan het adres in.",
  da: "Hvis Roon Core ikke findes automatisk på dit netværk, skal du angive dens adresse.",
  no: "Hvis Roon Core ikke blir funnet automatisk i nettverket ditt, skriv inn adressen.",
  sv: "Om Roon Core inte hittas automatiskt i ditt nätverk anger du dess adress.",
  fi: "Jos Roon Corea ei löydy verkostasi automaattisesti, anna sen osoite.",
  pl: "Jeśli Roon Core nie zostanie znaleziony automatycznie w Twojej sieci, wpisz jego adres.",
  hu: "Ha a Roon Core nem található automatikusan a hálózatodon, add meg a címét."
};

/** Confirmation screen of the action to delete all configuration data: title. */
export const DELETE_TITLE: LanguageText = {
  en: "Delete all configuration data?",
  de: "Alle Konfigurationsdaten löschen?",
  fr: "Supprimer toutes les données de configuration ?",
  it: "Eliminare tutti i dati di configurazione?",
  es: "¿Eliminar todos los datos de configuración?",
  pt: "Eliminar todos os dados de configuração?",
  nl: "Alle configuratiegegevens verwijderen?",
  da: "Slet alle konfigurationsdata?",
  no: "Slette alle konfigurasjonsdata?",
  sv: "Radera alla konfigurationsdata?",
  fi: "Poistetaanko kaikki määritystiedot?",
  pl: "Usunąć wszystkie dane konfiguracji?",
  hu: "Törlöd az összes konfigurációs adatot?"
};

/** Confirmation screen of the action to delete all configuration data. */
export const DELETE_MESSAGE: LanguageText = {
  en: "All zones, settings and the pairing with the Roon Core are deleted. The media-player entities of this integration become unavailable.\n\nTo use the integration again, run the setup and enable the extension in Roon.",
  de: "Alle Zonen, Einstellungen und die Kopplung mit dem Roon Core werden gelöscht. Die Medienplayer-Entitäten dieser Integration sind danach nicht mehr verfügbar.\n\nUm die Integration wieder zu verwenden, führe das Setup aus und aktiviere die Erweiterung in Roon.",
  fr: "Toutes les zones, tous les paramètres et l'appairage avec le Roon Core sont supprimés. Les entités lecteur multimédia de cette intégration ne sont plus disponibles.\n\nPour utiliser à nouveau l'intégration, lancez la configuration et activez l'extension dans Roon.",
  it: "Tutte le zone, le impostazioni e l'associazione con il Roon Core vengono eliminate. Le entità media player di questa integrazione non saranno più disponibili.\n\nPer usare di nuovo l'integrazione, esegui la configurazione e abilita l'estensione in Roon.",
  es: "Se eliminan todas las zonas, los ajustes y la vinculación con el Roon Core. Las entidades de reproductor multimedia de esta integración dejarán de estar disponibles.\n\nPara volver a usar la integración, ejecuta la configuración y activa la extensión en Roon.",
  pt: "Todas as zonas, definições e o emparelhamento com o Roon Core são eliminados. As entidades de leitor multimédia desta integração deixam de estar disponíveis.\n\nPara voltar a usar a integração, executa a configuração e ativa a extensão no Roon.",
  nl: "Alle zones, instellingen en de koppeling met de Roon Core worden verwijderd. De mediaspeler-entiteiten van deze integratie zijn daarna niet meer beschikbaar.\n\nOm de integratie weer te gebruiken, voer je de installatie uit en schakel je de extensie in Roon in.",
  da: "Alle zoner, indstillinger og parringen med Roon Core slettes. Medieafspiller-entiteterne for denne integration er derefter ikke længere tilgængelige.\n\nFor at bruge integrationen igen skal du køre opsætningen og aktivere udvidelsen i Roon.",
  no: "Alle soner, innstillinger og paringen med Roon Core slettes. Mediespiller-entitetene til denne integrasjonen er deretter ikke lenger tilgjengelige.\n\nFor å bruke integrasjonen igjen, kjør oppsettet og aktiver utvidelsen i Roon.",
  sv: "Alla zoner, inställningar och parkopplingen med Roon Core raderas. Integrationens mediespelar-entiteter är sedan inte längre tillgängliga.\n\nFör att använda integrationen igen kör du konfigurationen och aktiverar tillägget i Roon.",
  fi: "Kaikki alueet, asetukset ja yhdistäminen Roon Coreen poistetaan. Tämän integraation mediasoitinentiteetit eivät ole sen jälkeen käytettävissä.\n\nJos haluat käyttää integraatiota uudelleen, suorita asetus ja ota laajennus käyttöön Roonissa.",
  pl: "Wszystkie strefy, ustawienia i parowanie z Roon Core zostaną usunięte. Encje odtwarzacza multimediów tej integracji przestaną być dostępne.\n\nAby ponownie używać integracji, uruchom konfigurację i włącz rozszerzenie w Roon.",
  hu: "Az összes zóna, beállítás és a Roon Core-ral való párosítás törlődik. Az integráció médialejátszó entitásai ezután nem lesznek elérhetők.\n\nAz integráció újbóli használatához futtasd a beállítást, és engedélyezd a bővítményt a Roonban."
};
