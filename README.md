# Boring Logger

A dependency-free, offline-first field logger for boring activities, mud-rotary cuttings, samples, casing, loop installation, grouting, safety observations, and photos.

## Data protection model

The app writes each field change to a transactional IndexedDB database on the phone. The header reports `Saving locally…` until the transaction completes, then reports the confirmed save time. A separate append-only audit journal records changed values.

Local autosave protects against closing or reloading the app. It does not protect against a lost, damaged, reset, or cleared phone. Use **Backup → Create and verify ZIP backup** during the shift and at shift close, then move the downloaded ZIP off the phone.

Each ZIP contains:

- the complete restorable database;
- the append-only audit journal;
- four CSV reports;
- original stored photo data and metadata;
- CRC-32 ZIP checks and SHA-256 checksums in `manifest.json`.

The app reads the completed ZIP back and verifies it before reporting success. **Restore a backup** validates every checksum, downloads a safety copy of current data, and then replaces the local database.

## Field use

1. Open the deployed app while online.
2. Add it to the phone's Home Screen.
3. Open it once from the Home Screen before going offline.
4. Never use private/incognito browsing.
5. Confirm the header says **Saved** after entry.
6. Create a ZIP after major milestones and at shift close.
7. Move each ZIP to a computer, cloud drive, or external drive.
8. Periodically test restoring a backup on a second browser/device.

Use **+ 25 ft** for routine interval samples. Use **+ Soil change** for additional samples observed between routine intervals; enter the actual change/sample depths. Additional soil-change samples do not move the next scheduled 25-foot interval.

The generated-file confirmation means the ZIP passed internal verification. It does not mean the file has been copied off the phone.

## Local development

The app must be served over HTTP rather than opened as a `file://` URL:

```powershell
python -m http.server 8000
```

Then open `http://localhost:8000`.

## GitHub Pages deployment

1. Create a public GitHub repository and upload the project files.
2. Open **Settings → Pages**.
3. Under **Build and deployment**, select **Deploy from a branch**.
4. Select the main branch and `/ (root)`, then save.
5. Open the published HTTPS URL and install it on the phone.

Application code is hosted by GitHub. Field records and photos are not uploaded to the repository.

## Required acceptance tests before field use

- Enter text, immediately close the app, reopen it, and confirm recovery.
- Repeat while in airplane mode.
- Add several photos and create a verified ZIP.
- Open the CSV files on a separate computer.
- Restore the ZIP in a separate browser profile and compare record/photo counts.
- Reboot the phone and confirm recovery.
- Deny location and camera permissions and confirm normal data entry still works.
- Verify that a failed or unavailable storage write produces a prominent error.

No software can guarantee zero loss from every device failure. For costly field operations, keep an independent paper or phone-notes contingency record until the app has passed the acceptance tests on the actual field phone.
