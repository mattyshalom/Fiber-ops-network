# FreeRADIUS for TN-FiberOPs (docs/p9-billing.md). The configuration is copied
# in (not mounted) so it is owned by freerad and not writable by others;
# FreeRADIUS refuses to start otherwise.
FROM freeradius/freeradius-server:3.2.11
COPY --chown=freerad:freerad --chmod=640 sql /etc/freeradius/mods-enabled/sql
COPY --chown=freerad:freerad --chmod=640 default /etc/freeradius/sites-available/default
COPY --chown=freerad:freerad --chmod=640 clients.conf /etc/freeradius/clients.conf
