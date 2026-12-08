# Tarish Core on the Gcore Ubuntu VM

This deploys the authenticated API for desktop clients. The API listens only on `127.0.0.1`; the existing Apache HTTPS virtual host proxies `/api` requests to it. Never expose port 3001 directly to the internet.

## 1. Point the domain to the VM

Create an `A` record for `tarish.iq` pointing to `89.44.197.66`. Allow time for DNS propagation. The desktop client rejects plain HTTP and should use the domain, not the raw IP.

## 2. Install runtime and create service directories

Connect to Ubuntu over SSH using your own trusted account. Do not send SSH credentials or private keys to anyone.

Tarish Core requires Node.js 22 or newer with `node:sqlite` support. Install Node.js 22 LTS using the official Node.js distribution instructions, then install the system packages:

```bash
sudo apt update
sudo apt install -y ca-certificates curl gnupg apache2 certbot python3-certbot-apache git
sudo install -d -m 0755 /etc/apt/keyrings
curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | sudo gpg --dearmor -o /etc/apt/keyrings/nodesource.gpg
echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" | sudo tee /etc/apt/sources.list.d/nodesource.list
sudo apt update
sudo apt install -y nodejs
node --version
```

Create a dedicated service account and persistent data directory:

```bash
sudo useradd --system --home /nonexistent --shell /usr/sbin/nologin tarish
sudo install -d -o root -g root -m 0755 /opt/tarish-core
sudo chown YOUR_SSH_USER:YOUR_SSH_USER /opt/tarish-core
sudo install -d -o tarish -g tarish -m 0700 /var/lib/tarish-core
```

## 3. Optionally migrate existing local data before first start

If you want the VM to start with an existing Tarish Core database, exit Tarish Core on every computer first. This lets SQLite close cleanly. Copy the entire data directory, not just one SQLite file; it contains the profile index and each profile database.

From Windows PowerShell, replace `YOUR_SSH_USER` with your own Ubuntu account:

```powershell
scp -r "$env:APPDATA\Tarish Core\data" YOUR_SSH_USER@tarish.iq:/tmp/tarish-data
```

On the VM, copy the files into the persistent data directory before starting the service:

```bash
sudo cp -a /tmp/tarish-data/. /var/lib/tarish-core/
sudo chown -R tarish:tarish /var/lib/tarish-core
```

Keep a separate backup of the original Windows data directory. If this is an existing VM deployment, stop the service and take a backup before replacing any database files.

## 4. Build and configure the API

Clone the repository and build the bundled server:

```bash
sudo -u YOUR_SSH_USER git clone https://github.com/TarishDevs/Tarish_Account-programs-.git /opt/tarish-core
cd /opt/tarish-core
npm ci
npm run build:server
```

Create the private environment file and generate a unique one-time setup secret:

```bash
sudo cp deploy/tarish.env.example /etc/tarish-core.env
openssl rand -base64 48
sudo nano /etc/tarish-core.env
sudo chown root:tarish /etc/tarish-core.env
sudo chmod 0640 /etc/tarish-core.env
```

Paste the generated value as `TARISH_SETUP_SECRET`. Do not commit it or share it. The other example values bind the API to loopback and keep databases in `/var/lib/tarish-core`.

Install and start the systemd service:

```bash
sudo cp /opt/tarish-core/deploy/tarish-core.service /etc/systemd/system/tarish-core.service
sudo systemctl daemon-reload
sudo systemctl enable --now tarish-core
sudo systemctl status tarish-core --no-pager
curl http://127.0.0.1:3001/api/auth/status
```

## 5. Route HTTPS API requests through Apache

The domain currently responds through Apache. Preserve its existing site and TLS virtual host; do not install or enable Nginx on the same ports. Enable Apache's proxy modules and install the API proxy snippet:

```bash
sudo a2enmod proxy proxy_http headers
sudo install -m 0644 /opt/tarish-core/deploy/apache/tarish-core-proxy.conf /etc/apache2/conf-available/tarish-core-proxy.conf
sudo apachectl -S
```

Use `apachectl -S` to locate the existing HTTPS virtual host for `tarish.iq`. Add this line inside that host's `<VirtualHost *:443>` block:

```apache
Include /etc/apache2/conf-available/tarish-core-proxy.conf
```

Then validate and reload Apache:

```bash
sudo apachectl configtest
sudo systemctl reload apache2
```

If Apache does not already have a valid certificate for `tarish.iq`, obtain one with `sudo certbot --apache -d tarish.iq`. In the Gcore firewall and Ubuntu firewall, allow SSH and TCP ports 80/443 only. Do not allow inbound TCP 3001. Keep SSH access available before enabling UFW:

```bash
sudo ufw allow OpenSSH
sudo ufw allow 'Apache Full'
sudo ufw enable
sudo ufw status
```

Verify `https://tarish.iq/api/instance` reports `"hosted":true`.

## 6. Create the administrator and connect clients

On the Tarish Core desktop app, choose **الاتصال بخادم الشركة**, enter `https://tarish.iq`, then connect. On the first connection, create the administrator using the generated setup secret and a unique password of at least 12 characters. If local profile data was migrated, the admin account is granted access to all existing profiles; otherwise the setup creates the first profile.

After creating the admin, remove `TARISH_SETUP_SECRET` from `/etc/tarish-core.env` and restart the service:

```bash
sudo nano /etc/tarish-core.env
sudo systemctl restart tarish-core
```

The admin can create financial profiles and create a separate staff login within each selected profile. Staff accounts can only access profiles to which they have been assigned. Admin accounts can access all profiles.

## Backups and operations

Back up `/var/lib/tarish-core` regularly, including `profiles.sqlite`, `tarish.sqlite`, the `profiles/` directory, and any SQLite WAL files. Prefer a coordinated backup while the service is stopped, retain encrypted copies off the VM, and test restoration before relying on the backup. Monitor service logs with:

```bash
sudo journalctl -u tarish-core -n 100 --no-pager
```
