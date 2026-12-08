# Unified document reader deployment

From the repository on a fresh Ubuntu server:

```bash
sudo bash scripts/install-ubuntu.sh
```

This installs Docker Engine and Compose using Docker's official Ubuntu repository, builds the application images, starts PostgreSQL, runs migrations, seeds the platform administrator and starts the application services. Existing `.env` values are preserved. Configure the server domain and TLS reverse proxy for public access as described in `DEPLOY_RUNBOOK.md`.

LibreOffice is a system dependency, not a Python package. `backend/Dockerfile` installs `libreoffice-writer`, fontconfig, compatible fonts, Poppler and OCR. The installer checks the renderer and font availability before starting the application. Python packages remain in `backend/requirements.txt`.

Office uploads retain their original bytes. The server generates and caches a PDF derivative; PDF and Office documents use the same PDF reader and styles. Downloads expose the original uploaded Office file and the viewing PDF. Draft PDF downloads retain the uncontrolled watermark.

For Windows development, install LibreOffice or set `OFFICE_LAYOUT_CONVERTER` to a local `soffice.exe`. Licensed fonts used by the originals must be installed on the rendering host; the container supports an `AMO_LICENSED_FONT_DIR` mount. Conversion does not guarantee identical pagination where source fonts are unavailable.

The Ubuntu bootstrap requires a checked-out release, network access and sudo. A fresh-server deployment must still be verified on the actual target server; Windows checks do not establish Ubuntu deployment success.
