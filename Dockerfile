FROM node:current-alpine

RUN apk update

RUN apk add pianobar bash openssl alsa-utils alsaconf screen

WORKDIR /root

COPY . .

RUN chmod a+x /root/bin/*

RUN chmod a+x /root/Patiobar/install.sh

RUN cd /root/Patiobar && /bin/bash -v /root/Patiobar/install.sh

CMD ["/bin/sh /root/bin/pbstart"]
ENTRYPOINT sh /root/bin/pbstart

EXPOSE 3000
