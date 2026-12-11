# Cloud Run behind HTTPS Load Balancer, Cloud CDN, and Cloud Armor

This runbook sets up an external HTTPS load balancer in front of the public Cloud Run service. Keep Cloud Run ingress open until the HTTPS forwarding rule is live, the domain resolves to its reserved IP, and the managed certificate is `ACTIVE`.

The repository does not contain the production domain or GCP credentials. Replace `SITE_DOMAIN` below with the real domain before running these commands. The Cloud Build `_RESTRICT_INGRESS` substitution defaults to `false`; set it to `true` in the build trigger only after the cutover checks at the end pass.

## 1. Set deployment values

```bash
export PROJECT_ID="$(gcloud config get-value project)"
export REGION="europe-central2"
export SERVICE="dankiv-writer-site"
export SITE_DOMAIN="example.com" # Replace with the domain serving this site
export NEG="dankiv-writer-serverless-neg"
export BACKEND="dankiv-writer-backend-service"
export EDGE_POLICY="dankiv-writer-edge"
export ADDRESS="dankiv-writer-lb-ip"
export CERT="dankiv-writer-managed-cert"
export URL_MAP="dankiv-writer-url-map"
export HTTPS_PROXY="dankiv-writer-https-proxy"
export HTTPS_FORWARDING_RULE="dankiv-writer-https-forwarding-rule"

gcloud config set project "$PROJECT_ID"
```

## 2. Create the Cloud Armor edge policy

The edge throttle rule starts in preview mode. It records which `/api/` requests would exceed 300 requests per client IP per minute without blocking real visitors. Review Cloud Armor request logs and tune the threshold before enforcement.

```bash
gcloud compute security-policies create "$EDGE_POLICY" \
  --type=CLOUD_ARMOR_EDGE \
  --description="Edge policy for the Dankiv Writer site"

gcloud compute security-policies rules create 1000 \
  --security-policy="$EDGE_POLICY" \
  --expression="request.path.lower().urlDecode().startsWith('/api/')" \
  --action=throttle \
  --rate-limit-threshold-count=300 \
  --rate-limit-threshold-interval-sec=60 \
  --conform-action=allow \
  --exceed-action=deny-429 \
  --enforce-on-key=IP \
  --preview
```

## 3. Create the CDN backend and attach the edge policy

```bash
gcloud compute network-endpoint-groups create "$NEG" \
  --region="$REGION" \
  --network-endpoint-type=serverless \
  --cloud-run-service="$SERVICE"

sed "s/PROJECT_ID/${PROJECT_ID}/g" deploy/cdn-loadbalancer.yaml \
  > /tmp/dankiv-writer-backend.yaml

gcloud compute backend-services import "$BACKEND" \
  --source=/tmp/dankiv-writer-backend.yaml \
  --global

gcloud compute backend-services update "$BACKEND" \
  --global \
  --edge-security-policy="$EDGE_POLICY"
```

The policy must be attached to the CDN backend. An unattached Cloud Armor policy has no effect.

## 4. Create the HTTPS frontend

```bash
gcloud compute addresses create "$ADDRESS" --global --ip-version=IPV4
gcloud compute ssl-certificates create "$CERT" \
  --domains="$SITE_DOMAIN" \
  --global

gcloud compute url-maps create "$URL_MAP" --default-service="$BACKEND"
gcloud compute target-https-proxies create "$HTTPS_PROXY" \
  --url-map="$URL_MAP" \
  --ssl-certificates="$CERT"

gcloud compute forwarding-rules create "$HTTPS_FORWARDING_RULE" \
  --global \
  --target-https-proxy="$HTTPS_PROXY" \
  --address="$ADDRESS" \
  --ports=443

gcloud compute addresses describe "$ADDRESS" --global --format='value(address)'
```

Create or update the domain's DNS `A` record to the printed IP. Wait until the managed certificate becomes `ACTIVE`:

```bash
gcloud compute ssl-certificates describe "$CERT" --global --format='value(managed.status)'
```

## 5. Close the direct Cloud Run route

First verify the public domain serves the site over HTTPS through the load balancer. Then apply the ingress restriction:

```bash
gcloud run services update "$SERVICE" \
  --region="$REGION" \
  --ingress=internal-and-cloud-load-balancing \
  --no-default-url
```

After that succeeds, set the Cloud Build trigger substitution `_RESTRICT_INGRESS=true`. Every later deployment will preserve the restricted ingress and disabled `run.app` URL. `deploy/cloudrun-service.yaml` contains the same secure target configuration.

## 6. Verify the cutover

- The custom domain serves the site with a valid HTTPS certificate.
- Cloud Armor logs show the edge policy on requests to the CDN backend.
- The preview throttle rule is producing useful observations; enforce it only after checking legitimate traffic.
- Direct requests to the Cloud Run `run.app` URL fail, while requests through the HTTPS load balancer continue to work.
