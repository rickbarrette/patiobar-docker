FROM alpine:latest

RUN apk update

RUN apk add pianobar bash openssl alsa-utils alsaconf

WORKDIR /root

COPY . .

#UN chmod a+x /root/bin/*

#UN chmod a+x /root/Patiobar/install.sh

#UN /bin/bash -v /root/Patiobar/install.sh

#CMD ["/bin/sh /root/bin/pbstart"]
#NTRYPOINT sh /root/bin/pbstart
ENTRYPOINT /root/bin/pbtest

#EXPOSE 3000
