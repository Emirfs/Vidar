# What does the infrastructure check watch?

The boxes only work when what is around them works: the MQTT broker they talk through, this service, the
computer it runs on, and the way out to the internet. `InfraScanner` (`apps/service/src/infra-health.ts`)
reads all of that every 10 minutes. It uses cheap, read-only probes and calls no model:

- **Brokers:** for each MQTT broker, whether Vidar is connected and how long a fresh TCP connection to it
  takes.
- **This computer:**
  - the free space of the drive holding Vidar's data;
  - free memory;
  - how busy the CPU was since the last reading.
- **Certificates:** the end date of the TLS certificate of each broker on a TLS port, and of any `host:port`
  you list.
- **The way out:** a TCP connection to `1.1.1.1:443` and a lookup of `example.com`. You can change both, or
  leave them empty to skip them.
- **This service:** how late its event loop runs, how much memory it uses, how long it has been up.

The rules (`infraFindings`) turn one reading into findings:

- a broker not connected or slow;
- disk under 10 % free (critical under 5 %);
- memory under 5 % free;
- CPU above 95 % in two readings in a row;
- a certificate ending within 14 days (or unreadable);
- no internet or no DNS;
- an event loop more than 2 s late.

Each finding opens an incident for `@infra` (the lead when it is off), and each one is resolved again by
itself once the reading is fine.

## A link to field outages

When many boxes drop at once, the health check opens one site or fleet outage. If a broker, the internet or
DNS is down at that moment, the outage's evidence says so. Then `@tech` does not chase each box while
`@infra` fixes the real cause.

## Turning it on

Like the health checks, these checks start off. Field records › Settings has the switch, the limits (under
"Advanced", with their defaults) and the latest reading. "Check now" reads everything at once, even while the checks are off, and raises nothing
then.
