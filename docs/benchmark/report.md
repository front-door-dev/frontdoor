# Frontdoor benchmark

reproducible · mode: **scripted** · model: `scripted`

> Scripted trajectories (the same steps a competent agent takes), tokens **estimated** as chars/4 of every request the agent loop sends, with no prompt-cache discount. Reproducible and free; run `live` mode for real API usage.

| Agent | Runs | Success | Median turns | Median input tokens | Median total tokens | vs Frontdoor |
| --- | --- | --- | --- | --- | --- | --- |
| frontdoor | 3 | 100% | 9 | 25,101 | 25,374 | 1.0× |
| baseline-aria | 3 | 100% | 24 | 330,987 | 331,655 | 13.1× |
| baseline-html | 3 | 100% | 24 | 691,097 | 691,756 | 27.3× |

![Median tokens per task](report.svg)

## Tasks

- `tlv-jfk-nonstop`: Book the cheapest nonstop flight from TLV to JFK on 2027-02-01 for 1 adult, Standard fare.
- `tlv-lhr-2pax`: Book the cheapest flight from TLV to LHR on 2027-03-01 for 2 adults, Basic fare.
- `tlv-cdg-flex`: Book the cheapest flight from TLV to CDG on 2027-04-01 for 1 adult, Flex fare.
