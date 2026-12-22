#!/bin/sh
# deploy-hook certbot: после продления сертификата nginx перечитывает его.
systemctl reload nginx
