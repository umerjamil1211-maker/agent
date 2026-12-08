<?php

namespace App\Services;

/** Interprets only the immutable form version that actually collected the answers. */
class LinkedInMapper
{
    private const FIELDS = ['FIRST_NAME', 'LAST_NAME', 'WORK_EMAIL', 'EMAIL', 'WORK_PHONE_NUMBER',
        'PHONE_NUMBER', 'JOB_TITLE', 'COUNTRY', 'COMPANY_NAME', 'LINKEDIN_PROFILE_LINK'];
    private const COUNTRIES = 'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW';

    public function map(array $form, array $response): array
    {
        $held = ['fields' => [], 'provenance' => [], 'reason' => 'snapshot_mismatch'];
        $urn = 'urn:li:versionedLeadGenForm:(urn:li:leadGenForm:' . ($form['id'] ?? '') . ',' . ($form['versionId'] ?? '') . ')';
        if (($response['versionedLeadGenFormUrn'] ?? null) !== $urn ||
            empty($form['owner']['organization']) || ($response['owner'] ?? null) !== $form['owner']) return $held;
        if (!is_array($form['content']['questions'] ?? null) || !is_array($response['formResponse']['answers'] ?? null)) {
            $held['reason'] = 'malformed_answers'; return $held;
        }
        $questions = []; $values = []; $seen = []; $reason = null; $answers = [];
        foreach ($form['content']['questions'] as $q) {
            $id = $q['questionId'] ?? null;
            if (!(is_int($id) || (is_string($id) && ctype_digit($id))) || isset($questions[$id])) {
                $held['reason'] = 'ambiguous_questions'; return $held;
            }
            $questions[$id] = $q;
        }
        foreach ($response['formResponse']['answers'] as $answer) {
            $id = $answer['questionId'] ?? null;
            if (!(is_int($id) || (is_string($id) && ctype_digit($id))) || isset($seen[$id]) || !isset($questions[$id])) {
                $reason = 'ambiguous_answers'; continue;
            }
            $seen[$id] = true; $q = $questions[$id]; $field = $q['predefinedField'] ?? null;
            // Other predefined fields (including demographic data) are deliberately not retained.
            if ($field !== null && !in_array($field, self::FIELDS, true)) continue;
            $answers[] = ['question' => $q, 'answer' => $answer];
            if ($field !== null) {
                $text = $answer['answerDetails']['textQuestionAnswer']['answer'] ?? null;
                if (!is_string($text) || isset($values[$field])) { $reason = 'ambiguous_answers'; continue; }
                $values[$field] = trim($text);
            }
        }
        $name = trim(($values['FIRST_NAME'] ?? '') . ' ' . ($values['LAST_NAME'] ?? ''));
        $email = $this->email($values['WORK_EMAIL'] ?? null) ?: $this->email($values['EMAIL'] ?? null);
        $phone = $this->phone($values['WORK_PHONE_NUMBER'] ?? null) ?: $this->phone($values['PHONE_NUMBER'] ?? null);
        $country = $values['COUNTRY'] ?? null;
        if (!in_array($country, explode(' ', self::COUNTRIES), true)) $country = null;
        if ($name === '' || mb_strlen($name) > 255 || (!$email && !$phone)) $reason = $reason ?: 'incomplete_identity';
        $jobTitle = $values['JOB_TITLE'] ?? null;
        if ($jobTitle === '') $jobTitle = null;
        if ($jobTitle !== null && mb_strlen($jobTitle) > 255) $reason = $reason ?: 'field_too_long';
        $submitted = $response['submittedAt'] ?? null;
        if (!is_int($submitted) || $submitted < 0 || $submitted > 253402214400000) {
            $held['reason'] = 'invalid_timestamp'; return $held;
        }
        return ['fields' => ['name' => $name, 'email' => $email, 'phone' => $phone,
            'job_title' => $jobTitle, 'country' => $country, 'medium' => 'LinkedIn Lead Gen Forms',
            'lead_status' => 'General Comments', 'lead_date' => gmdate('Y-m-d', intdiv($submitted, 1000))],
            'provenance' => ['answers' => $answers, 'legalInfo' => $form['content']['legalInfo'] ?? [],
                'consentResponses' => $response['formResponse']['consentResponses'] ?? [],
                'versionedLeadGenFormUrn' => $urn, 'submittedAt' => $submitted], 'reason' => $reason];
    }

    private function email(?string $value): ?string
    {
        return $value && strlen($value) <= 100 && filter_var($value, FILTER_VALIDATE_EMAIL) ? strtolower($value) : null;
    }

    public function phone(?string $value): ?string
    {
        if (!$value || !preg_match('/^\+?[0-9\s().-]+$/D', $value)) return null;
        $digits = preg_replace('/\D/', '', $value);
        return strlen($digits) >= 7 && strlen($digits) <= 15 ? (strpos($value, '+') === 0 ? '+' : '') . $digits : null;
    }
}
