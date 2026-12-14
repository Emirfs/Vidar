# Journal, 2026-12-07

## 15:20:22 · message

0.8.0 is out, update it

- 15:20:24 `device_firmware` {"op":"releases"}
- 15:20:24 `device_list` {}
- 15:20:27 `device_status` {}
- 15:20:28 `box` {"box":"fa-00000001"}
- 15:20:28 `box_backup` {"op":"take","box":"fa-00000001"}
- 15:20:30 `device_firmware` {"op":"start","kind":"esp","path":"fw_releases\\esp-0.8.0.bin"}
- 15:20:32 `device_firmware` {"op":"status"}
- 15:20:33 `device_firmware` {"op":"status"}
- 15:20:38 `edit` {"path":"MEMORY.md","old_text":"## Next","new_text":"- ESP 0.8.0 update started…

> I started updating the ESP from 0.7.2 to 0.8.0; the upload has not finished yet.
> 
> **Before it started**
> - It was online, signal −61 dBm.
> - STM 0.2.9 was running with no active fault.
> 
> I will check 0.8.0 runs once the board restarts.


## 15:21:19 · message

do the STM after the ESP

- 15:21:20 `device_firmware` {"op":"status"}
- 15:21:24 `edit` {"path":"MEMORY.md","old_text":"Do not update the STM.","new_text":"Update the STM after the ESP…

> Queued. The ESP update is still running, at 12%.
> 
> 1. Once 0.8.0 is up I check that the STM answers.
> 2. Then I update the STM from 0.2.9 to 0.3.0.


## 16:09:33 · message

I labeled from the local page, did it arrive?

- 16:09:36 `device_status` {}
- 16:09:36 `device_label` {"op":"log","after":0}
- 16:09:37 `shell` {"command":"Get-Content labels\\labels.jsonl"}
  - failed: exit code 1: the file is locked
- 16:09:42 `device_notes` {"op":"read"}

> Decode the label before/after frames.

- 16:09:52 `protocol_card` {"op":"list"}
- 16:09:55 to Field technician: the off command is proven now
- 16:09:57 from Field technician: noted, thanks
- 16:09:58 error: The model's rate limit was reached

> Yes, both labels you made arrived, and the off command is proven now.
> 
> | Label | Time | Change on the line |
> |---|---|---|
> | OFF | 16:07:46 | b2 `AF`→`AE` |
> | ON | 16:08:28 | `AE`→`AF` |

