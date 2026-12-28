import { ConfigList, ConfigOption } from '@site/src/components/ConfigOption';
import Tabs from '@theme/Tabs';
import TabItem from '@theme/TabItem';

# Storage

WUD uses an embedded SQLite database (managed via Drizzle ORM) stored at `/store/wud.sqlite` by default.

To persist WUD state across container restarts and removals, mount `/store` as a persistent volume on your host.

:::info[Automatic Migration from legacy LokiJS]
If you are upgrading from an older version of WUD that used LokiJS (`wud.json`), WUD will **automatically migrate** all your containers, history, and app state into the new `wud.sqlite` database upon startup. The legacy `wud.json` file will then be renamed to `wud.json.migrated` as a backup.
:::

### Configuration Options

<ConfigList>
  <ConfigOption
    name="WUD_STORE_PATH"
    type="path"
    required={false}
    defaultValue="/store"
    supported="Directory path">
    Directory where database files are stored
  </ConfigOption>

  <ConfigOption
    name="WUD_STORE_FILE"
    type="string"
    required={false}
    defaultValue="wud.sqlite"
    supported="File name">
    Name of the SQLite database file
  </ConfigOption>

  <ConfigOption
    name="WUD_UPDATE_MARKER"
    type="path"
    required={false}
    defaultValue="$WUD_STORE_PATH/updating"
    supported="File path">
    File that exists while the Docker or Docker Compose trigger updates a container (fork)
  </ConfigOption>

  <ConfigOption
    name="WUD_SHUTDOWN_DRAINTIMEOUT"
    type="number"
    required={false}
    defaultValue="0"
    supported="Milliseconds">
    How long a stopping WUD waits for the updates in progress (fork)
  </ConfigOption>
</ConfigList>

### Updates in progress (fork)

While the Docker or Docker Compose trigger updates a container (hooks, pull,
recreation and the rollback health gate included), WUD keeps a file at
`WUD_UPDATE_MARKER` (`updating` in the store folder by default). It is written
atomically and holds JSON: the WUD process `pid`, `since` (when the first of the
current updates started) and `updates`, one entry per container (`key`,
`watcher`, `container`, `startedAt`). It is rewritten when an update starts or
ends and removed when the last one ends. A process that is killed can leave it
behind, so WUD removes it at startup; treat it as current only while WUD runs
and was started before `since`.

On `SIGTERM` or `SIGINT` (`docker stop`), WUD stops its scheduled and
event-driven watches and refuses to start any new update. It then waits up to
`WUD_SHUTDOWN_DRAINTIMEOUT` milliseconds for the updates already running to
finish, health gate included, before it closes the store and exits. The forced
exit comes 10 seconds after that. Give `docker stop -t` more than the drain
timeout plus 10 seconds, or Docker kills WUD first. An update still running at
the timeout is cut off and its marker is left in place.

### Examples

<Tabs>
<TabItem value="docker-compose" label="Docker Compose">

```yaml
services:
  whatsupdocker:
    image: getwud/wud
    ...
    volumes:
      - /path-on-my-host:/store
```

</TabItem>
<TabItem value="docker" label="Docker">

```bash
docker run \
  -v /path-on-my-host:/store \
  ...
  getwud/wud
```

</TabItem>
</Tabs>
