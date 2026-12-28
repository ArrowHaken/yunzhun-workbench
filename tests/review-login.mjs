import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';

export const reviewAccount={id:'reviewer-test',name:'审核专员',password:randomUUID()};
export async function loginReview($){
  assert.equal(await $('#railReview,[data-grade-review],[data-review-order]').count(),0);
  await $('#railReviewPreview').click();
  await $('[data-review-account]').click();
  await $('.rv-login [name=username]').fill(reviewAccount.name);
  await $('.rv-login [name=password]').fill(reviewAccount.password);
  await $('.rv-login [type=submit]').click();
  await $('#railReview.on').waitFor();
}
