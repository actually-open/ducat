# Encryption keys in AWS KMS

Ducat encrypts two kinds of thing at rest, and with KMS set up neither key it needs is ever stored on the server.

| What | How it is sealed | Wrapped by |
|---|---|---|
| Files in R2 (receipts, invoices, vendor logos, profile pictures) | Each file with its own AES-256-GCM key | `KMS_FILES_KEY_ID`, one KMS request per file sealed or opened |
| Bank and processor credentials, companies' AI keys, authenticator app secrets | AES-256-GCM with one secrets key | `KMS_SECRETS_KEY_ID`, unwrapped once when the server starts |

Every KMS request carries an encryption context naming what it is for (`purpose` is `ducat-file` with the file's
id, or `ducat-secrets` with the key's id). KMS will not unwrap a key under any other context, so a wrapped key
copied to another row does not open, and CloudTrail shows which file each request was for.

The secrets key is made by KMS the first time the server starts with KMS set up. It is kept, wrapped, in the
`encryption_keys` table.

## How the server reaches AWS

Through Render's OpenID Connect token, so no AWS access key is stored anywhere. AWS trusts Render as an identity
provider, and lets this one service assume one role. That role may use these two keys and nothing else.

The server reads the token again whenever its AWS credentials run out:

- `AWS_WEB_IDENTITY_TOKEN_FILE`: a file Render keeps current (the AWS SDK's usual setting), or
- `AWS_WEB_IDENTITY_TOKEN`: the token itself, in the environment.

> This assumes Render issues an OIDC token to the service. Before setting up the trust policy, check Render's
> docs for its issuer URL, the audience it puts in the token, and how the subject (`sub`) names a service.
> The values below in angle brackets come from there.

## Setting it up in AWS

1. **Two keys.** In KMS, create two symmetric keys (*Encrypt and decrypt*), in the same region as the servers:
   `alias/ducat-files` and `alias/ducat-secrets`. Turn on automatic rotation for both. KMS keeps every earlier
   version, so nothing needs rewrapping when it rotates.

2. **Render as an identity provider.** In IAM > Identity providers, add an *OpenID Connect* provider:
   - Provider URL: `<Render's OIDC issuer URL>`
   - Audience: `<the audience in Render's token>`, often `sts.amazonaws.com`

3. **A role for the API service.** Create a role for *Web identity* with that provider. Its trust policy should
   admit only the `ducat-api` service:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Principal": { "Federated": "arn:aws:iam::<account>:oidc-provider/<issuer host and path>" },
         "Action": "sts:AssumeRoleWithWebIdentity",
         "Condition": {
           "StringEquals": {
             "<issuer host and path>:aud": "<audience>",
             "<issuer host and path>:sub": "<Render's subject for ducat-api>"
           }
         }
       }
     ]
   }
   ```

4. **What the role may do.** Attach this permissions policy. It allows only these two keys, each only for its own
   purpose:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Effect": "Allow",
         "Action": ["kms:GenerateDataKey", "kms:Encrypt", "kms:Decrypt"],
         "Resource": "arn:aws:kms:<region>:<account>:key/<files key id>",
         "Condition": { "StringEquals": { "kms:EncryptionContext:purpose": "ducat-file" } }
       },
       {
         "Effect": "Allow",
         "Action": ["kms:GenerateDataKey", "kms:Decrypt"],
         "Resource": "arn:aws:kms:<region>:<account>:key/<secrets key id>",
         "Condition": { "StringEquals": { "kms:EncryptionContext:purpose": "ducat-secrets" } }
       }
     ]
   }
   ```

   `kms:Encrypt` on the files key is only for moving existing file keys over (step 6). It can be taken away
   afterwards.

## Turning it on

5. **Settings on `ducat-api`** in Render:
   - `AWS_REGION`
   - `AWS_ROLE_ARN`: the role from step 3
   - `KMS_FILES_KEY_ID` and `KMS_SECRETS_KEY_ID`: the key ARNs (an alias ARN works too)
   - `AWS_WEB_IDENTITY_TOKEN_FILE` or `AWS_WEB_IDENTITY_TOKEN`, as Render provides the token

   Keep `FLORIN_SECRET_KEY` and any `FILES_MASTER_KEY` for now: they are what opens everything sealed before.

6. **Deploy.** At start the server:
   - makes the secrets key;
   - seals every credential, AI key and authenticator secret again under it;
   - moves every file key from the old master key to KMS.

   The files in R2 are not touched. The start-up log says what moved:

   ```
     secrets:  sealed with secrets key 3f9c…, wrapped by AWS KMS arn:aws:kms:…; resealed 42 under it
   Files: rewrapped 310 keys under KMS
   ```

   If KMS cannot be reached, or the role may not use a key, the server stops before taking requests. The
   version that was running stays up.

7. **Retire the old keys.** Once a start logs nothing left to move and nothing *under a key not set here*:
   - Remove `FILES_MASTER_KEY` and `FILES_MASTER_KEYS_PREVIOUS`.
   - `FLORIN_SECRET_KEY` stays only while anything could still be sealed under it. With KMS set up, nothing new
     is, so it can go after that start too.

## Things to know

- **Losing access to a key loses the data.** If a KMS key is deleted, or the role loses access, the files or
  secrets it wraps cannot be opened. KMS waits 7 to 30 days before deleting a key. Keep the deletion window long,
  and limit who may schedule a deletion.
- **Cost.** About $1 a month per key, plus about $0.03 per 10,000 requests. That is one request for each file
  uploaded or opened, and one per secrets key when the server starts.
- **Local development** needs none of this. Without `KMS_*` set, the server uses the keys from
  `FLORIN_SECRET_KEY` as before (or a fixed development key, against a local database). To try KMS from a laptop,
  set the `KMS_*` values and `AWS_REGION`; the SDK then uses whatever AWS profile or keys it finds.
