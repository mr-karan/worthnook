
### Verify the image

Sign in to the [GitHub CLI](https://cli.github.com/). Before you update, check that the Worthnook release workflow built this image from `v{{version}}`.

```sh
gh attestation verify oci://ghcr.io/worthnook/worthnook@{{digest}} \
  --repo worthnook/worthnook --source-ref refs/tags/v{{version}} \
  --signer-workflow worthnook/worthnook/.github/workflows/release.yml
```

### Update with Docker Compose

[Copy a backup off the host](https://github.com/worthnook/worthnook/blob/v{{version}}/server/README.md#backups) first. In your existing Compose directory, keep your `.env` and volume. Change the `image` line to pin this release by digest.

```yaml
image: ghcr.io/worthnook/worthnook:{{version}}@{{digest}}
```

```sh
docker compose pull worthnook
docker compose up -d --wait worthnook
```

For a new install, download the attached `docker-compose.yml`. It pins version `{{version}}` for amd64 and arm64.
