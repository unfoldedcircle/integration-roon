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
  en: "Select Roon zones",
  de: "Roon-Zonen auswählen",
  fr: "Sélectionner les zones Roon",
  it: "Seleziona le zone Roon",
  es: "Seleccionar zonas de Roon",
  pt: "Selecionar zonas Roon",
  nl: "Roon-zones selecteren",
  da: "Vælg Roon-zoner",
  no: "Velg Roon-soner",
  sv: "Välj Roon-zoner",
  fi: "Valitse Roon-alueet",
  pl: "Wybierz strefy Roon",
  hu: "Roon zónák kiválasztása"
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
