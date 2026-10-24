# Hunter Browser Worker (`hunter-worker.service`)

Comprehensive technical architecture, workflow diagrams, dependencies, and operational runbook for Hunter's background browser automation daemon.

---

## 1. Overview & Purpose

**Hunter** is an automated career copilot and application pipeline. While job ingestion, resume tailoring, and email tracking execute inside the main FastAPI API (`fastapi.service`), **automated browser submission** drives headless Chromium across untrusted external third-party job boards (Greenhouse, Lever, Ashby, Workday).

To prevent browser-based remote code execution or sandbox exploits from accessing system keys or master database records, browser automation is isolated in a separate, unprivileged background daemon: **`hunter-worker.service`** ([ADR-028](../../docs/ADR.md#adr-028-hunters-browser-worker-holds-no-api-credential)).

---

## 2. Architecture & Security Model

```mermaid
graph TD
    subgraph Internet ["Untrusted Internet"]
        Portals["Third-Party Job Portals\n(Greenhouse, Lever, Workday)"]
    end

    subgraph Host ["Linux Host / EC2 Instance"]
        subgraph WorkerZone ["Isolated Worker Sandbox (hunter-worker.service)"]
            Worker["Hunter Worker Daemon\n(server/hunter_worker)\nUser: hunter-worker"]
            Chromium["Headless Chromium\n(Playwright Sandbox)"]
            WorkerEnv["/etc/hunter-worker/worker.env\n(NO AWS/KMS/JWT keys)"]
            Worker --> Chromium
            Worker -.-> WorkerEnv
        end

        subgraph APIZone ["API Process (fastapi.service)"]
            FastAPI["FastAPI / Uvicorn\nUser: ec2-user\nEnv: /etc/environment"]
            Broker["Secrets Broker\n(server/services/hunter/broker.py)"]
            KMS["AWS KMS Client"]
            FastAPI --> Broker
            FastAPI --> KMS
        end

        subgraph IPC ["Inter-Process Communication"]
            Socket["Unix Domain Socket\n/run/hunter-broker/broker.sock\n(Permissions: 0660, Group: hunter-broker)\nAuth: SO_PEERCRED UID Check"]
        end

        subgraph DB ["PostgreSQL Database"]
            PG[(PostgreSQL)]
        end
    end

    Worker -->|"1. Single-Secret Request\n(Live Lease + Valid Origin)"| Socket
    Socket -->|"2. Authenticated Peer"| Broker
    Worker -->|"3. Column-restricted queries\n(Role: hunter_worker)"| PG
    FastAPI -->|"Full Table Access\n(Role: postgres)"| PG
    Chromium -->|"4. HTTPS Form Automation\n(Restricted by IPAddressDeny)"| Portals
```

### The 4 Security Isolation Principles (ADR-028)

1. **Exit 78 Guard (Zero Master Credentials)**:
   - The worker process inspects its environment at boot. If `AWS_ACCESS_KEY_ID`, `JWT_SECRET`, or any `KMS_KEY_ID` are present, it **immediately exits with code 78** and stays down.
2. **Unix Broker for Just-in-Time Secrets**:
   - The worker cannot decrypt portal passwords or personal answers. It requests individual secrets on-demand across `/run/hunter-broker/broker.sock`.
   - The broker verifies kernel-level peer credentials (`SO_PEERCRED == HUNTER_BROKER_WORKER_UID`) and verifies that the worker holds an active, unexpired lease token for that specific target job.
3. **Database Privilege Separation**:
   - Connects as role `hunter_worker`, with **zero permissions** on secret tables (`portal_secrets`, `answers`, `mail_*`, `public.users` passwords).
   - PostgreSQL guard triggers (`trg_hunter_worker_application_guard`) strictly reject unauthorized state moves (e.g. forging a lease or skipping user approval).
4. **Kernel Egress Filtering (cgroups)**:
   - Systemd applies `IPAddressDeny` over private IPs, AWS metadata service (`169.254.169.254`), and loopback (`127.0.0.0/8`).
   - Only explicitly allowed addresses in `/etc/systemd/system/hunter-worker.service.d/allow.conf` (Database & DNS) can be reached locally.

---

## 3. Workflow Lifecycle

```mermaid
sequenceDiagram
    autonumber
    participant UI as User / UI
    participant API as FastAPI Autopilot
    participant DB as PostgreSQL
    participant Worker as Hunter Worker
    participant Broker as Unix Broker
    participant Portal as Job Board (e.g. Greenhouse)

    UI->>API: User approves tailored application
    API->>DB: Status -> 'scheduled' (scheduled_at <= now)
    loop Every poll_seconds
        Worker->>DB: Claim next due job (FOR UPDATE SKIP LOCKED)
        DB-->>Worker: Leased Job (Token, Target URL, Snapshot SHA)
    end
    Worker->>Broker: Ping & Request Portal Credentials (Token + Origin)
    Broker->>Broker: Validate SO_PEERCRED, Token & Lease
    Broker-->>Worker: Release single credential / answer
    Worker->>Worker: Launch Chromium & open apply_url
    Worker->>Portal: Navigate & Fill Form fields
    Worker->>DB: Record submit_clicked_at (Click Journaling)
    Worker->>Portal: Click Submit Button
    Worker->>Portal: Verify Confirmation text / redirect
    alt Submission Confirmed
        Worker->>DB: Status -> 'awaiting_verification' or 'submitted'
    else Form Error / Unknown Question
        Worker->>DB: Status -> 'needs_input' (Clears approval)
    end
```

---

## 4. Dependencies & Prerequisites

| Layer | Component | Requirement |
| :--- | :--- | :--- |
| **OS** | Linux (Amazon Linux 2023, RHEL, Ubuntu) | Systemd 232+ with cgroups v2 egress filtering support |
| **System User** | `hunter-worker` | Non-login system account (`id -u hunter-worker` recorded in API config) |
| **IPC Group** | `hunter-broker` | Shared group between API runner (`ec2-user`) and `hunter-worker` |
| **Browser** | Headless Chromium | Pinned via Playwright (`/opt/pw-browsers/chromium`) |
| **Libraries** | X11 / Graphics | `alsa-lib`, `atk`, `gtk3`, `mesa-libgbm`, `nss`, `pango`, `libdrm`, `libxkbcommon` |
| **Database** | PostgreSQL | Dedicated role `hunter_worker` with column-level grants & guard triggers |
| **Hardware** | RAM & CPU | Recommended **>= 1.5 GB RAM** (or `t3.small` / `t3.micro` with 2 GB Swap file) |

---

## 5. Configuration Files

### A. Worker Environment (`/etc/hunter-worker/worker.env`)
> [!CAUTION]
> Never copy the API `.env` here. Only include the minimal worker variables.

```dotenv
DATABASE_URL=postgresql+asyncpg://hunter_worker:<password>@127.0.0.1:5432/rjwebapp
HUNTER_BROKER_SOCKET=/run/hunter-broker/broker.sock
HUNTER_BROWSER_EXECUTABLE=/opt/pw-browsers/chromium
```

### B. API Environment (`/etc/environment` or `/home/ec2-user/fastapi/.env`)

```dotenv
HUNTER_WORKER_ENABLED=true
HUNTER_BROKER_SOCKET=/run/hunter-broker/broker.sock
HUNTER_BROKER_GROUP=hunter-broker
HUNTER_BROKER_WORKER_UID=992
```

### C. Systemd Egress Override (`/etc/systemd/system/hunter-worker.service.d/allow.conf`)

```ini
[Service]
IPAddressAllow=127.0.0.1/32 10.0.0.2/32
```
*(Replace `10.0.0.2` with your nameserver from `/etc/resolv.conf`)*.

### D. FastAPI Runtime Directory Drop-in (`/etc/systemd/system/fastapi.service.d/hunter-broker.conf`)

```ini
[Service]
RuntimeDirectory=hunter-broker
RuntimeDirectoryMode=0750
```

---

## 6. Commands Reference (Cheat Sheet)

### Service Management

| Action | Command |
| :--- | :--- |
| **Check Worker Status** | `sudo systemctl status hunter-worker.service` |
| **Start Worker** | `sudo systemctl start hunter-worker.service` |
| **Stop Worker** | `sudo systemctl stop hunter-worker.service` |
| **Restart Worker** | `sudo systemctl restart hunter-worker.service` |
| **Enable on Boot** | `sudo systemctl enable hunter-worker.service` |
| **Disable on Boot** | `sudo systemctl disable hunter-worker.service` |
| **Reload Service Changes** | `sudo systemctl daemon-reload` |

### Log Inspection

```bash
# Follow live worker logs
sudo journalctl -u hunter-worker.service -f

# View recent worker logs (last 50 lines)
sudo journalctl -u hunter-worker.service -n 50 --no-pager

# Check FastAPI broker activity logs
sudo journalctl -u fastapi.service -n 50 --no-pager | grep -i broker
```

### Verification & Health Diagnostics

```bash
# Verify broker socket existence and permissions
ls -la /run/hunter-broker/broker.sock
# Expected output: srw-rw---- 1 root hunter-broker 0 ... broker.sock

# Verify worker system user UID
id -u hunter-worker

# Check automation status from the API
curl -s -H "Authorization: Bearer <ADMIN_JWT>" https://rjasti.com/api/hunter/automation/status
# Expected: {"worker_enabled": true, "worker_online": true, ...}
```

---

## 7. Troubleshooting Common Errors

| Log Message / Symptom | Root Cause | Solution |
| :--- | :--- | :--- |
| **`hunter_worker_ping_failed code=unavailable`** | Socket not created or unreachable | Ensure `HUNTER_BROKER_SOCKET` is in `/etc/environment` and `fastapi.service` has `RuntimeDirectory=hunter-broker`. Restart `fastapi.service`. |
| **`error=ProgrammingError`** | `hunter_worker` role missing DB table grants | Run the `DO $grants$ ...` SQL block on PostgreSQL to assign column-level grants. |
| **Process exits with code `78`** | Forbidden master credential in `worker.env` | Remove any `AWS_*`, `JWT_SECRET`, or `KMS_KEY_ID` from `/etc/hunter-worker/worker.env`. |
| **Server times out or SSH freezes during Chromium install** | OOM / Memory exhaustion on nano/micro EC2 | Create a 2 GB swap file (`sudo mkswap /swapfile; sudo swapon /swapfile`) and stop web services during install. |
| **`apt-get: command not found` (Exit 127)** | Running `--with-deps` on Amazon Linux/RHEL | Run `playwright install chromium` without `--with-deps`, and install system libraries with `sudo dnf install -y alsa-lib atk gtk3 ...`. |
