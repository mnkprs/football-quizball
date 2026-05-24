/**
 * ISO 3166-1 alpha-2 country codes, paired with English display names from
 * `Intl.DisplayNames`. Resolved once at module load.
 *
 * Source codes are kept as a plain string array. Names are produced at
 * runtime so we don't ship a translated copy in source.
 *
 * If `Intl.DisplayNames` is unavailable (older runtimes, certain test
 * environments), the raw 2-letter code is used as the name. Sorted by
 * `localeCompare` on the resolved name.
 */

export interface Country {
  readonly code: string;
  readonly name: string;
}

const ISO_3166_1_ALPHA_2: readonly string[] = [
  'AD','AE','AF','AG','AI','AL','AM','AO','AQ','AR','AS','AT','AU','AW','AX','AZ',
  'BA','BB','BD','BE','BF','BG','BH','BI','BJ','BL','BM','BN','BO','BQ','BR','BS',
  'BT','BV','BW','BY','BZ',
  'CA','CC','CD','CF','CG','CH','CI','CK','CL','CM','CN','CO','CR','CU','CV','CW',
  'CX','CY','CZ',
  'DE','DJ','DK','DM','DO','DZ',
  'EC','EE','EG','EH','ER','ES','ET',
  'FI','FJ','FK','FM','FO','FR',
  'GA','GB','GD','GE','GF','GG','GH','GI','GL','GM','GN','GP','GQ','GR','GS','GT',
  'GU','GW','GY',
  'HK','HM','HN','HR','HT','HU',
  'ID','IE','IL','IM','IN','IO','IQ','IR','IS','IT',
  'JE','JM','JO','JP',
  'KE','KG','KH','KI','KM','KN','KP','KR','KW','KY','KZ',
  'LA','LB','LC','LI','LK','LR','LS','LT','LU','LV','LY',
  'MA','MC','MD','ME','MF','MG','MH','MK','ML','MM','MN','MO','MP','MQ','MR','MS',
  'MT','MU','MV','MW','MX','MY','MZ',
  'NA','NC','NE','NF','NG','NI','NL','NO','NP','NR','NU','NZ',
  'OM',
  'PA','PE','PF','PG','PH','PK','PL','PM','PN','PR','PS','PT','PW','PY',
  'QA',
  'RE','RO','RS','RU','RW',
  'SA','SB','SC','SD','SE','SG','SH','SI','SJ','SK','SL','SM','SN','SO','SR','SS',
  'ST','SV','SX','SY','SZ',
  'TC','TD','TF','TG','TH','TJ','TK','TL','TM','TN','TO','TR','TT','TV','TW','TZ',
  'UA','UG','UM','US','UY','UZ',
  'VA','VC','VE','VG','VI','VN','VU',
  'WF','WS',
  'XK',
  'YE','YT',
  'ZA','ZM','ZW',
];

function buildCountries(): readonly Country[] {
  let display: Intl.DisplayNames | null = null;
  try {
    display = new Intl.DisplayNames(['en'], { type: 'region' });
  } catch {
    display = null;
  }

  const resolved: Country[] = ISO_3166_1_ALPHA_2.map((code) => {
    let name = code;
    if (display) {
      try {
        const resolvedName = display.of(code);
        if (resolvedName && resolvedName.length > 0) {
          name = resolvedName;
        }
      } catch {
        // keep code as fallback name
      }
    }
    return { code, name };
  });

  resolved.sort((a, b) => a.name.localeCompare(b.name));
  return resolved;
}

export const COUNTRIES: readonly Country[] = buildCountries();
