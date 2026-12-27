*start
[bg storage="background.png"][play storage="tone.ogg"][mark name="opening"]吉里吉里モードの動作テストです。[r]画面をタップすると進みます。[p]
[cm]音は聞こえていますか？[r]次の画面で選んでください。[p]
[link target="*yes" text="はい、聞こえます"][link target="*no" text="いいえ、聞こえません"][s]
*yes
[bg storage="background2.png"][mark name="yes"]「はい」を選びました。[r]これで動作テストは終わりです。[p]
[jump target="*start"]
*no
[se storage="tone.wav"][mark name="no"]「いいえ」を選びました。[r]別の音（WAV）を鳴らしました。[p]
[jump target="*start"]
