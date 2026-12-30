/** The addresses a controller signs for a pod's copy: S3's own presigned-URL example, and what may be asked. */
import { describe, expect, it } from 'vitest'
import { SaveSigner, signedUrl } from '../../src/pods/save-sign.js'

describe('signedUrl', () => {
  it('is the signature AWS documents for a presigned GET', () => {
    // https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html
    const url = signedUrl({
      method: 'GET', key: 'test.txt', expires: 86_400, now: new Date('2013-05-24T00:00:00Z'),
      config: { bucket: 'examplebucket', region: 'us-east-1', endpoint: 'https://{bucket}.s3.amazonaws.com' },
      creds: { id: 'AKIAIOSFODNN7EXAMPLE', secret: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' },
    })
    expect(url).toMatch(/^https:\/\/examplebucket\.s3\.amazonaws\.com\/test\.txt\?/)
    expect(url).toContain('X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404')
  })
  it('puts the bucket in the path of a store whose host does not name it', () => {
    const url = signedUrl({ method: 'PUT', key: 'pods/pod-a/talk.tgz', now: new Date(), config: { bucket: 'b1', region: 'auto', endpoint: 'https://store.example' }, creds: { id: 'k', secret: 's', token: 't' } })
    expect(url).toMatch(/^https:\/\/store\.example\/b1\/pods\/pod-a\/talk\.tgz\?/)
    expect(url).toContain('X-Amz-Security-Token=t')
  })
})

describe('SaveSigner', () => {
  const env = { AWS_CONTAINER_CREDENTIALS_FULL_URI: 'http://169.254.170.23/v1/credentials' }
  const creds = async () => new Response(JSON.stringify({ AccessKeyId: 'AK', SecretAccessKey: 'S', Token: 'T', Expiration: new Date(Date.now() + 3_600_000).toISOString() }))
  it('signs one part of one pod, for fifteen minutes, with the credentials of the cluster, read once', async () => {
    let asked = 0
    const s = new SaveSigner({ bucket: 'copies', region: 'us-east-1' }, env, (async () => { asked++; return creds() }) as never)
    const a = await s.url('pod-a', { op: 'put', part: 'talk' })
    expect(a.url).toMatch(/^https:\/\/copies\.s3\.us-east-1\.amazonaws\.com\/pods\/pod-a\/talk\.tgz\?.*X-Amz-Expires=900/)
    await s.url('pod-a', { op: 'get', part: 'work' })
    expect(asked).toBe(1)
  })
  it('signs a file many pods need by its content, beside the pods\' own folders, and nothing but a SHA-256', async () => {
    const s = new SaveSigner({ bucket: 'copies', region: 'us-east-1' }, env, creds as never)
    expect((await s.fileUrl('ab'.repeat(32), { op: 'get' })).url).toContain(`/pods/files/${'ab'.repeat(32)}?`)
    for (const bad of ['../pod-a/talk.tgz', 'AB'.repeat(32), '']) await expect(s.fileUrl(bad, { op: 'get' })).rejects.toThrow(/SHA-256/)
    await expect(s.fileUrl('ab'.repeat(32), { op: 'delete' } as never)).rejects.toThrow(/op is put or get/)
  })
  it('refuses another part or verb, a plain http store, and no credentials', async () => {
    const s = new SaveSigner({ bucket: 'copies', region: 'us-east-1' }, env, creds as never)
    await expect(s.url('pod-a', { op: 'delete', part: 'talk' } as never)).rejects.toThrow(/op is put or get/)
    await expect(s.url('pod-a', { op: 'get', part: '../x' } as never)).rejects.toThrow(/part is talk or work/)
    expect(() => new SaveSigner({ bucket: 'copies', region: 'us-east-1', endpoint: 'http://store.example' })).toThrow(/https/)
    await expect(new SaveSigner({ bucket: 'copies', region: 'us-east-1' }, {}).url('pod-a', { op: 'get', part: 'talk' })).rejects.toThrow(/no credentials/)
  })
})
