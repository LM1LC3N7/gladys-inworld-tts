// -----------------------------------------------------------------------------
// Every text shown to the user, in English and French. `{name}` placeholders
// are filled by `t`. No text carries a key, a secret or the spoken text.
// -----------------------------------------------------------------------------

export const ALL_TEXTS = {
  // Status (Configuration screen).
  not_configured: {
    en: 'Enter the API key of your Inworld account (the Base64 credentials of the Portal).',
    fr: 'Saisissez la clé d’API de votre compte Inworld (les identifiants Base64 du Portal).',
  },
  key_invalid: {
    en: 'The API key is not valid: paste the “Basic (Base64)” credentials copied from the Inworld Portal (letters, digits, “+”, “/”, “=”, no space).',
    fr: 'La clé d’API n’est pas valide : collez les identifiants « Basic (Base64) » copiés depuis le Portal Inworld (lettres, chiffres, « + », « / », « = », sans espace).',
  },
  model_invalid: { en: 'Unknown Inworld model.', fr: 'Modèle Inworld inconnu.' },
  voice_invalid: {
    en: 'A voice is not valid: enter the voice ID shown in the Inworld voice library (e.g. Ashley, or workspace__voice for a voice of yours).',
    fr: 'Une voix n’est pas valide : saisissez l’identifiant de voix affiché dans la bibliothèque de voix Inworld (par ex. Ashley, ou espace__voix pour une voix à vous).',
  },
  language_invalid: { en: 'Unknown default language.', fr: 'Langue par défaut inconnue.' },
  speed_invalid: { en: 'Unknown speaking speed.', fr: 'Vitesse de parole inconnue.' },
  limit_invalid: {
    en: 'The limit per 24 hours must be a whole number between 500 and 10,000,000 characters.',
    fr: 'La limite par 24 heures doit être un nombre entier de 500 à 10 000 000 caractères.',
  },
  max_text_invalid: {
    en: 'The maximum length of a text must be a whole number between 100 and 2,000 characters.',
    fr: 'La longueur maximale d’un texte doit être un nombre entier de 100 à 2 000 caractères.',
  },
  config_unread: {
    en: 'The configuration could not be read from Gladys yet; trying again.',
    fr: 'La configuration n’a pas encore pu être lue depuis Gladys ; nouvel essai en cours.',
  },
  ready: {
    en: 'Ready. The key is checked by Inworld at the first announcement or with the Test button.',
    fr: 'Prêt. La clé est vérifiée par Inworld à la première annonce ou avec le bouton Tester.',
  },
  not_persisted: {
    en: 'Ready, but the character counter is not saved (/data unread, read-only or slow): only {sends} requests are allowed in 24 hours until it is.',
    fr: 'Prêt, mais le compteur de caractères n’est pas enregistré (/data non lu, en lecture seule ou lent) : seules {sends} requêtes sont permises en 24 heures tant qu’il ne l’est pas.',
  },
  limit_fallback: {
    en: 'The reserve budget of {sends} requests in 24 hours is used while /data is unread or cannot be written: nothing more is sent until it works again.',
    fr: 'Le budget de secours de {sends} requêtes en 24 heures est épuisé alors que /data est illisible ou non inscriptible : plus rien n’est envoyé tant qu’il ne refonctionne pas.',
  },
  working: {
    en: 'Inworld answered (model {model}); {used} characters sent in the last 24 hours.',
    fr: 'Inworld a répondu (modèle {model}) ; {used} caractères envoyés ces dernières 24 heures.',
  },
  refused: {
    en: 'Inworld refused this API key (HTTP 401: wrong, deleted or expired key). Nothing is sent with it until the key changes or the Test button succeeds.',
    fr: 'Inworld a refusé cette clé d’API (HTTP 401 : clé erronée, supprimée ou expirée). Plus rien n’est envoyé avec elle tant que la clé ne change pas ou que le bouton Tester ne réussit pas.',
  },
  denied: {
    en: 'Inworld denied the synthesis (HTTP 403): check the plan, the model and the voice. The key itself is not taken as refused.',
    fr: 'Inworld a refusé la synthèse (HTTP 403) : vérifiez l’offre, le modèle et la voix. La clé elle-même n’est pas tenue pour refusée.',
  },
  no_credit: {
    en: 'Inworld says the account cannot pay (HTTP 402): add credit or check the plan on the Inworld Portal. No request before {time} (UTC).',
    fr: 'Inworld indique que le compte ne peut pas payer (HTTP 402) : ajoutez du crédit ou vérifiez l’offre sur le Portal Inworld. Aucune requête avant {time} (UTC).',
  },
  paused: {
    en: 'Inworld asked to slow down or failed: no request before {time} (UTC).',
    fr: 'Inworld a demandé de ralentir ou a échoué : aucune requête avant {time} (UTC).',
  },
  invalid: {
    en: 'Inworld refused the request ({detail}): check the voice IDs. The request stays counted.',
    fr: 'Inworld a refusé la requête ({detail}) : vérifiez les identifiants des voix. La requête reste comptée.',
  },
  timeout: {
    en: 'Inworld did not answer in time (the request may have been billed: it is not sent again).',
    fr: 'Inworld n’a pas répondu à temps (la requête a pu être facturée : elle n’est pas renvoyée).',
  },
  network: {
    en: 'Inworld could not be reached, or the connection was cut (network).',
    fr: 'Inworld est injoignable, ou la connexion a été coupée (réseau).',
  },
  bad_answer: {
    en: 'Inworld sent an answer that is not an MP3 clip.',
    fr: 'Inworld a envoyé une réponse qui n’est pas un clip MP3.',
  },
  too_large: {
    en: 'The clip is larger than the 5 MB Gladys accepts.',
    fr: 'Le clip dépasse les 5 Mo acceptés par Gladys.',
  },
  limit_reached: {
    en: 'The limit of {limit} characters in 24 hours is reached ({used} sent): nothing more is sent until older requests leave the 24-hour window, or a higher limit.',
    fr: 'La limite de {limit} caractères en 24 heures est atteinte ({used} envoyés) : plus rien n’est envoyé avant que des requêtes plus anciennes sortent de la fenêtre de 24 heures, ou une limite plus haute.',
  },
  busy: {
    en: 'Too many announcements at once: this one was not sent.',
    fr: 'Trop d’annonces à la fois : celle-ci n’a pas été envoyée.',
  },
  empty_text: {
    en: 'Nothing to say: the text is empty.',
    fr: 'Rien à dire : le texte est vide.',
  },
  stopped: {
    en: 'The integration is stopping.',
    fr: 'L’intégration s’arrête.',
  },
  // The Test button.
  test_ok: {
    en: 'Inworld answered: model {model}, voice {voice}, {size} KB of MP3 in {ms} ms. Nothing is played here: try a “Play a notification” scene action.',
    fr: 'Inworld a répondu : modèle {model}, voix {voice}, {size} Ko de MP3 en {ms} ms. Rien n’est joué ici : essayez l’action de scène « Jouer une notification ».',
  },
  test_sentence_en: {
    en: 'Hello, this is Inworld speaking for Gladys.',
    fr: 'Hello, this is Inworld speaking for Gladys.',
  },
  test_sentence_fr: {
    en: 'Bonjour, ici Inworld qui parle pour Gladys.',
    fr: 'Bonjour, ici Inworld qui parle pour Gladys.',
  },
  test_sentence_de: {
    en: 'Hallo, hier spricht Inworld für Gladys.',
    fr: 'Hallo, hier spricht Inworld für Gladys.',
  },
};

/** The text of `key` in `lang` ('fr' or English), placeholders filled. */
export function t(key, lang = 'en', vars = {}) {
  const entry = ALL_TEXTS[key] ?? ALL_TEXTS.network;
  const text = lang === 'fr' ? entry.fr : entry.en;
  return text.replace(/\{(\w+)\}/g, (m, name) => (name in vars ? String(vars[name]) : m));
}

/** Both languages, for setConnectionStatus and the action results. */
export function both(key, vars = {}) {
  return { en: t(key, 'en', vars), fr: t(key, 'fr', vars) };
}
