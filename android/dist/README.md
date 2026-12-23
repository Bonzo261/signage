# android/dist

Bij het bouwen van de server-image zet de workflow **Server-image** hier de APK van de Android-speler
(`dialoop-speler-<versie>.apk`), met de versiecode ernaast in `dialoop-speler-<versie>.json`. De Dockerfile kopieert deze map naar de image; de server biedt de APK
dan aan op `/apk`. Bouw je de image zelf zonder APK, dan geeft `/apk` een nette melding.
